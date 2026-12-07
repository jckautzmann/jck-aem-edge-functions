/*
Copyright 2025 Adobe. All rights reserved.
This file is licensed to you under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License. You may obtain a copy
of the License at http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software distributed under
the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
OF ANY KIND, either express or implied. See the License for the specific language
governing permissions and limitations under the License.
*/

import assert from 'assert';
import { handleRequest } from '../src/handler.js';
import { base64url, createSession, verifyJwt } from '../src/lib/session.js';

const settings = {
    ORIGIN_HOST: 'origin.example.live',
    OAUTH_CLIENT_ID: 'client-id',
    OAUTH_REDIRECT_URI: 'https://cdn.example.com/auth/callback',
    OAUTH_SCOPE: 'openid,email',
    OAUTH_AUTHORIZE_URL: 'https://ims.example.com/authorize',
    OAUTH_TOKEN_URL: 'https://ims.example.com/token',
    OAUTH_LOGOUT_URL: 'https://ims.example.com/logout',
};
const secrets = { JWT_SECRET: 'test-secret-0123456789-0123456789-0123456789', OAUTH_CLIENT_SECRET: 'client-secret' };
const getSecret = async (name) => secrets[name];

const idToken = (claims) => `h.${base64url(new TextEncoder().encode(JSON.stringify(claims)))}.s`;

// fetch stub: records calls and answers origin and IMS requests
const stubFetch = ({ originHeaders = {}, originStatus = 200, tokenResponse } = {}) => {
    const calls = [];
    const fetchFn = async (url, init = {}) => {
        calls.push({ url: String(url), init });
        if (String(url) === settings.OAUTH_TOKEN_URL) {
            return new Response(JSON.stringify(tokenResponse), { status: tokenResponse ? 200 : 400 });
        }
        return new Response('<html>page</html>', {
            status: originStatus,
            headers: { 'content-type': 'text/html', 'cache-control': 'max-age=7200', ...originHeaders },
        });
    };
    return { calls, fetchFn };
};

const call = (path, { cookie, method = 'GET', fetchFn } = {}) => handleRequest(
    new Request(`https://edge.example.net${path}`, { method, headers: cookie ? { cookie } : {} }),
    { settings, getSecret, fetchFn },
);

const sessionCookieFor = async (email) => `auth_token=${await createSession(secrets.JWT_SECRET, {
    email, name: email, groups: [email.split('@')[1]],
})}`;

describe('CUG request handler', function () {
    it('serves public pages from the origin, cacheable, without forwarding cookies', async function () {
        const { calls, fetchFn } = stubFetch({ originHeaders: { 'x-aem-cug-required': 'false', 'x-aem-cug-groups': 'a.com' } });
        const resp = await call('/index?utm=1', { cookie: 'auth_token=whatever; other=1', fetchFn });
        assert.equal(resp.status, 200);
        assert.equal(resp.headers.get('cache-control'), 'max-age=7200');
        assert.equal(resp.headers.get('x-aem-cug-required'), null);
        assert.equal(resp.headers.get('x-aem-cug-groups'), null);
        assert.equal(calls[0].url, 'https://origin.example.live/index');
        assert.equal(calls[0].init.headers.get('x-forwarded-host'), 'cdn.example.com');
        assert.equal(calls[0].init.headers.get('x-byo-cdn-type'), 'fastly');
        assert.equal(calls[0].init.headers.get('cookie'), null);
    });

    it('forwards the CDN x-forwarded-host header to the origin', async function () {
        const { calls, fetchFn } = stubFetch();
        await handleRequest(
            new Request('https://edge.example.net/index', { headers: { 'x-forwarded-host': 'www.example.org' } }),
            { settings, getSecret, fetchFn },
        );
        assert.equal(calls[0].init.headers.get('x-forwarded-host'), 'www.example.org');
    });

    it('redirects anonymous visitors of a protected page to IMS, uncacheable', async function () {
        const { fetchFn } = stubFetch({ originHeaders: { 'x-aem-cug-required': 'true' } });
        const resp = await call('/members/page?x=1', { fetchFn });
        assert.equal(resp.status, 302);
        assert.equal(resp.headers.get('cache-control'), 'private, no-store');
        const location = new URL(resp.headers.get('location'));
        assert.equal(`${location.origin}${location.pathname}`, settings.OAUTH_AUTHORIZE_URL);
        assert.equal(location.searchParams.get('redirect_uri'), settings.OAUTH_REDIRECT_URI);
        assert.equal(location.searchParams.get('code_challenge_method'), 'S256');
        const state = await verifyJwt(location.searchParams.get('state'), secrets.JWT_SECRET);
        assert.equal(state.originalPath, '/members/page?x=1');
    });

    it('serves a protected page privately to a user in the group, without CUG headers', async function () {
        const { fetchFn } = stubFetch({
            originHeaders: {
                'x-aem-cug-required': 'true', 'x-aem-cug-groups': 'adobe.com', 'x-aem-cug-login-path': '/l', 'surrogate-control': 'max-age=100',
            },
        });
        const resp = await call('/partners/page', { cookie: await sessionCookieFor('jane@adobe.com'), fetchFn });
        assert.equal(resp.status, 200);
        assert.equal(resp.headers.get('cache-control'), 'private, no-store');
        assert.equal(resp.headers.get('surrogate-control'), null);
        assert.deepEqual([...resp.headers.keys()].filter((k) => k.startsWith('x-aem-cug-')), []);
        assert.equal(await resp.text(), '<html>page</html>');
    });

    it('redirects a user outside the groups to /403', async function () {
        const { fetchFn } = stubFetch({ originHeaders: { 'x-aem-cug-required': 'true', 'x-aem-cug-groups': 'adobe.com' } });
        const resp = await call('/partners/page', { cookie: await sessionCookieFor('bob@example.com'), fetchFn });
        assert.equal(resp.status, 302);
        assert.equal(resp.headers.get('location'), '/403');
        assert.equal(resp.headers.get('cache-control'), 'private, no-store');
    });

    it('ignores an invalid session cookie', async function () {
        const { fetchFn } = stubFetch({ originHeaders: { 'x-aem-cug-required': 'true' } });
        const resp = await call('/members/page', { cookie: 'auth_token=garbage', fetchFn });
        assert.equal(resp.status, 302);
        assert.ok(resp.headers.get('location').startsWith(settings.OAUTH_AUTHORIZE_URL));
    });

    it('blocks drafts and unsupported methods', async function () {
        const { calls, fetchFn } = stubFetch();
        assert.equal((await call('/drafts/x', { fetchFn })).status, 404);
        assert.equal((await call('/page', { method: 'POST', fetchFn })).status, 405);
        assert.equal(calls.length, 0);
    });

    it('does not apply CUG to media requests', async function () {
        const { fetchFn } = stubFetch({ originHeaders: { 'x-aem-cug-required': 'true' } });
        const resp = await call(`/media_${'a'.repeat(40)}.png?width=750&x=1`, { fetchFn });
        assert.equal(resp.status, 200);
        assert.equal(resp.headers.get('x-aem-cug-required'), null);
    });

    describe('/auth routes', function () {
        it('/auth/login only accepts same-origin redirect targets', async function () {
            const resp = await call('/auth/login?redirect=//evil.com', {});
            const state = await verifyJwt(new URL(resp.headers.get('location')).searchParams.get('state'), secrets.JWT_SECRET);
            assert.equal(state.originalPath, '/');
        });

        it('/auth/callback exchanges the code and sets the session cookie with email-domain groups', async function () {
            const login = await call('/auth/login?redirect=/members/page');
            const state = new URL(login.headers.get('location')).searchParams.get('state');
            const { calls, fetchFn } = stubFetch({ tokenResponse: { id_token: idToken({ email: 'Jane@Adobe.com', name: 'Jane' }) } });

            const resp = await call(`/auth/callback?code=abc&state=${encodeURIComponent(state)}`, { fetchFn });
            assert.equal(resp.status, 302);
            assert.equal(resp.headers.get('location'), '/members/page');
            assert.equal(resp.headers.get('cache-control'), 'private, no-store');
            const body = new URLSearchParams(calls[0].init.body);
            assert.equal(body.get('code'), 'abc');
            assert.equal(body.get('client_secret'), 'client-secret');
            assert.ok(body.get('code_verifier'));

            const cookie = resp.headers.get('set-cookie');
            assert.match(cookie, /HttpOnly; Secure; SameSite=Lax/);
            const session = await verifyJwt(cookie.match(/auth_token=([^;]+)/)[1], secrets.JWT_SECRET);
            assert.equal(session.email, 'jane@adobe.com');
            assert.deepEqual(session.groups, ['adobe.com']);
        });

        it('/auth/callback rejects an invalid state', async function () {
            const { calls, fetchFn } = stubFetch();
            const resp = await call('/auth/callback?code=abc&state=forged', { fetchFn });
            assert.equal(resp.status, 400);
            assert.equal(calls.length, 0);
        });

        it('/auth/me reports the session or 401', async function () {
            assert.equal((await call('/auth/me')).status, 401);
            const resp = await call('/auth/me', { cookie: await sessionCookieFor('jane@adobe.com') });
            assert.deepEqual(await resp.json(), {
                authenticated: true, email: 'jane@adobe.com', name: 'jane@adobe.com', groups: ['adobe.com'],
            });
        });

        it('/auth/logout clears the cookie and redirects to IMS logout', async function () {
            const resp = await call('/auth/logout');
            assert.equal(resp.status, 302);
            assert.ok(resp.headers.get('location').startsWith(settings.OAUTH_LOGOUT_URL));
            assert.match(resp.headers.get('set-cookie'), /auth_token=; .*Max-Age=0/);
        });
    });
});
