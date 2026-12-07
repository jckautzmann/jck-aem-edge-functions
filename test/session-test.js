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
import {
    base64url, createSession, getSession, signJwt, verifyJwt,
} from '../src/lib/session.js';

const SECRET = 'test-secret-0123456789-0123456789-0123456789';

describe('Session JWT', function () {
    it('round-trips a session through the cookie header', async function () {
        const token = await createSession(SECRET, { email: 'a@adobe.com', name: 'A', groups: ['adobe.com'] });
        const session = await getSession(`foo=bar; auth_token=${token}; other=1`, SECRET);
        assert.equal(session.email, 'a@adobe.com');
        assert.deepEqual(session.groups, ['adobe.com']);
    });

    it('rejects a token signed with another secret or tampered with', async function () {
        const token = await createSession(SECRET, { email: 'a@adobe.com', groups: [] });
        assert.equal(await verifyJwt(token, 'another-secret'), null);

        const [header, , sig] = token.split('.');
        const forged = base64url(new TextEncoder().encode(JSON.stringify({
            email: 'admin@evil.com', groups: ['evil.com'], exp: Math.floor(Date.now() / 1000) + 3600,
        })));
        assert.equal(await verifyJwt(`${header}.${forged}.${sig}`, SECRET), null);
    });

    it('rejects expired tokens and tokens without expiry', async function () {
        const now = Math.floor(Date.now() / 1000);
        assert.equal(await verifyJwt(await signJwt({ exp: now - 10 }, SECRET), SECRET), null);
        assert.equal(await verifyJwt(await signJwt({ email: 'a@adobe.com' }, SECRET), SECRET), null);
    });

    it('returns null for a missing cookie or garbage', async function () {
        assert.equal(await getSession('', SECRET), null);
        assert.equal(await getSession('auth_token=garbage', SECRET), null);
    });
});
