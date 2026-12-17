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

// Request handler enforcing Closed User Groups (CUG) in front of AEM Edge Delivery.
// Kept free of any `fastly:*` import so it can be unit tested with mocha.

import { checkCugAccess } from './lib/cug.js';
import { handleCallback, redirectToLogin } from './lib/oauth.js';
import { proxyToOrigin } from './lib/origin.js';
import {
  clearSessionCookie, createSession, getSession, sessionCookie,
} from './lib/session.js';
import { isMediaRequest, isRUMRequest, safeRedirectPath } from './lib/utils.js';

const PRIVATE_CACHE_CONTROL = 'private, no-store';
const PUBLIC_METHODS = ['GET', 'HEAD', 'OPTIONS'];
const RUM_METHODS = ['GET', 'POST', 'OPTIONS'];

// Responses that depend on the visitor must never be stored by the CDN or shared caches.
const privateResponse = (body, init = {}) => {
  const headers = new Headers(init.headers);
  headers.set('cache-control', PRIVATE_CACHE_CONTROL);
  // Surrogate-Control takes precedence over Cache-Control for CDN caching
  headers.delete('surrogate-control');
  headers.delete('surrogate-key');
  return new Response(body, { ...init, headers });
};

const redirect = (location, headers = {}) => privateResponse(null, {
  status: 302,
  headers: { location, ...headers },
});

const json = (status, data) => privateResponse(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json' },
});

const text = (status, body) => privateResponse(body, {
  status,
  headers: { 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff' },
});

const makePrivate = (response) => privateResponse(response.body, {
  status: response.status,
  headers: response.headers,
});

/**
 * @param {Request} req
 * @param {object} ctx
 * @param {object} ctx.settings ORIGIN_HOST, OAUTH_* settings
 * @param {(name: string) => Promise<string>} ctx.getSecret
 * @param {typeof fetch} [ctx.fetchFn]
 * @param {object} [ctx.originFetchOptions] extra fetch options for origin requests
 * @returns {Promise<Response>}
 */
const handleRequest = async (req, {
  settings, getSecret, fetchFn = fetch, originFetchOptions = {},
}) => {
  const url = new URL(req.url);
  const { pathname } = url;
  const pathAndSearch = `${pathname}${url.search}`;

  if (pathname.startsWith('/drafts/')) {
    return new Response('Not Found', { status: 404 });
  }

  // --- Auth routes ---

  if (pathname === '/auth/callback') {
    const result = await handleCallback(url, settings, {
      jwtSecret: await getSecret('JWT_SECRET'),
      clientSecret: await getSecret('OAUTH_CLIENT_SECRET'),
      fetchFn,
    });
    if (result.error) {
      return result.status === 302
        ? redirect(result.headers.Location)
        : text(result.status, result.body);
    }
    const token = await createSession(await getSecret('JWT_SECRET'), result.userInfo);
    return redirect(result.originalPath, { 'set-cookie': sessionCookie(token) });
  }

  if (pathname === '/auth/login') {
    const target = safeRedirectPath(url.searchParams.get('redirect') || '/');
    const login = await redirectToLogin(target, settings, await getSecret('JWT_SECRET'));
    return redirect(login.headers.Location);
  }

  if (pathname === '/auth/logout') {
    const params = new URLSearchParams({
      client_id: settings.OAUTH_CLIENT_ID,
      redirect_uri: `${new URL(settings.OAUTH_REDIRECT_URI).origin}/`,
    });
    return redirect(`${settings.OAUTH_LOGOUT_URL}?${params}`, { 'set-cookie': clearSessionCookie() });
  }

  if (pathname === '/auth/me') {
    const session = await getSession(req.headers.get('cookie'), await getSecret('JWT_SECRET'));
    if (!session) {
      return json(401, { authenticated: false });
    }
    return json(200, {
      authenticated: true,
      email: session.email,
      name: session.name,
      groups: session.groups,
    });
  }

  // --- RUM and media bypass (no auth) ---

  if (isRUMRequest(pathname)) {
    if (!RUM_METHODS.includes(req.method)) {
      return new Response('Method Not Allowed', { status: 405 });
    }
    return (await proxyToOrigin(req, url, settings, fetchFn, originFetchOptions)).response;
  }

  if (!PUBLIC_METHODS.includes(req.method)) {
    return new Response('Method Not Allowed', { status: 405 });
  }

  if (isMediaRequest(pathname)) {
    return (await proxyToOrigin(req, url, settings, fetchFn, originFetchOptions)).response;
  }

  // --- All other requests: proxy, then enforce CUG ---

  const session = await getSession(req.headers.get('cookie'), await getSecret('JWT_SECRET'));
  const { response, originHeaders } = await proxyToOrigin(req, url, settings, fetchFn, originFetchOptions);

  switch (checkCugAccess(originHeaders, session).action) {
    case 'login': {
      const login = await redirectToLogin(pathAndSearch, settings, await getSecret('JWT_SECRET'));
      return redirect(login.headers.Location);
    }
    case 'forbidden':
      return redirect('/403');
    case 'serve_private':
      return makePrivate(response);
    default:
      return response;
  }
};

export { handleRequest };
