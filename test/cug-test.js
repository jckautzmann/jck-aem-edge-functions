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
import { checkCugAccess } from '../src/lib/cug.js';
import { buildResponseHeaders } from '../src/lib/origin.js';
import { safeRedirectPath, sanitizeSearchParams } from '../src/lib/utils.js';

const headers = (obj) => new Headers(obj);

describe('CUG access control', function () {
    const user = { email: 'jane@adobe.com', groups: ['adobe.com'] };

    it('serves public pages without a CUG header', function () {
        assert.equal(checkCugAccess(headers({}), null).action, 'serve');
        assert.equal(checkCugAccess(headers({ 'x-aem-cug-required': 'false' }), null).action, 'serve');
    });

    it('requires login when protected and anonymous', function () {
        assert.equal(checkCugAccess(headers({ 'x-aem-cug-required': 'true' }), null).action, 'login');
    });

    it('serves privately to any logged in user when no groups are set', function () {
        assert.equal(checkCugAccess(headers({ 'x-aem-cug-required': 'true' }), user).action, 'serve_private');
    });

    it('matches groups against the email domain, case-insensitively, with OR logic', function () {
        const h = headers({ 'x-aem-cug-required': 'true', 'x-aem-cug-groups': ' Example.com , ADOBE.com ' });
        assert.equal(checkCugAccess(h, user).action, 'serve_private');
    });

    it('forbids a logged in user outside the groups', function () {
        const h = headers({ 'x-aem-cug-required': 'true', 'x-aem-cug-groups': 'example.com' });
        assert.equal(checkCugAccess(h, user).action, 'forbidden');
    });

    it('ignores x-aem-cug-login-path', function () {
        const h = headers({ 'x-aem-cug-required': 'true', 'x-aem-cug-login-path': 'https://idp.example.com/login' });
        assert.equal(checkCugAccess(h, null).action, 'login');
    });
});

describe('Origin response headers', function () {
    it('strips every x-aem-cug-* header and hop-by-hop headers', function () {
        const out = buildResponseHeaders(headers({
            'x-aem-cug-required': 'true',
            'x-aem-cug-groups': 'adobe.com',
            'x-aem-cug-login-path': '/login',
            'content-length': '10',
            'content-type': 'text/html',
        }));
        assert.deepEqual([...out.keys()], ['content-type']);
    });
});

describe('Request utils', function () {
    it('only allows same-origin relative redirect paths', function () {
        assert.equal(safeRedirectPath('/members/page?x=1'), '/members/page?x=1');
        ['https://evil.com', '//evil.com', '/\\evil.com', 'members', '', undefined, '/a\nb']
            .forEach((value) => assert.equal(safeRedirectPath(value), '/'));
    });

    it('drops unknown query params for pages and keeps allowed ones for media and json', function () {
        assert.equal(sanitizeSearchParams('/page', '?utm=1'), '');
        assert.equal(sanitizeSearchParams('/data.json', '?sheet=a&x=1&limit=5'), '?limit=5&sheet=a');
    });
});
