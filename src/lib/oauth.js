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

// OAuth 2.0 Authorization Code flow with PKCE (RFC 7636) against Adobe IMS.
//
// - redirectToLogin starts the flow by redirecting to the IMS authorize endpoint
// - handleCallback completes the flow by exchanging the code for tokens
//
// The user's email domain becomes their group (user@adobe.com -> "adobe.com").
// PKCE state is carried in the OAuth `state` parameter as a signed JWT containing the
// verifier and the original path, so no server-side storage is needed.

import { base64url, base64urlDecode, signJwt, verifyJwt } from './session.js';
import { safeRedirectPath } from './utils.js';

const STATE_TTL = 300; // 5 minutes

const generatePkce = async () => {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(64)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url(digest) };
};

const parseJwtClaims = (token) => {
  try {
    const parts = token.split('.');
    if (parts.length < 2) return {};
    return JSON.parse(new TextDecoder().decode(base64urlDecode(parts[1])));
  } catch {
    return {};
  }
};

/**
 * @param {string} originalPath same-origin path (with query) to return to after login
 * @returns {Promise<{ status: number, headers: object, body: string }>}
 */
const redirectToLogin = async (originalPath, settings, jwtSecret) => {
  const { verifier, challenge } = await generatePkce();
  const now = Math.floor(Date.now() / 1000);

  const state = await signJwt({
    verifier,
    originalPath: safeRedirectPath(originalPath),
    iat: now,
    exp: now + STATE_TTL,
  }, jwtSecret);

  const params = new URLSearchParams({
    client_id: settings.OAUTH_CLIENT_ID,
    scope: settings.OAUTH_SCOPE,
    response_type: 'code',
    redirect_uri: settings.OAUTH_REDIRECT_URI,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
  });

  return {
    status: 302,
    headers: { Location: `${settings.OAUTH_AUTHORIZE_URL}?${params}` },
    body: '',
  };
};

/**
 * Handle the /auth/callback redirect from IMS.
 * On error returns { error: true, status, headers?, body }.
 * On success returns { error: false, userInfo, originalPath }.
 */
const handleCallback = async (url, settings, { jwtSecret, clientSecret, fetchFn = fetch }) => {
  const code = url.searchParams.get('code');
  const stateParam = url.searchParams.get('state');
  const error = url.searchParams.get('error');

  if (error) {
    return { error: true, status: 400, body: 'Authentication failed.' };
  }

  if (!code || !stateParam) {
    return { error: true, status: 302, headers: { Location: '/' }, body: '' };
  }

  const stored = await verifyJwt(stateParam, jwtSecret);
  if (!stored || !stored.verifier) {
    return { error: true, status: 400, body: 'Invalid or expired state' };
  }

  const tokenResp = await fetchFn(settings.OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: settings.OAUTH_CLIENT_ID,
      client_secret: clientSecret,
      code,
      code_verifier: stored.verifier,
      redirect_uri: settings.OAUTH_REDIRECT_URI,
    }).toString(),
  });

  if (tokenResp.status !== 200) {
    return { error: true, status: 502, body: 'Authentication failed. Please try again.' };
  }

  const tokens = await tokenResp.json();
  const claims = parseJwtClaims(tokens.id_token || tokens.access_token || '');
  const email = String(claims.email || claims.sub || '').toLowerCase();
  if (!email) {
    return { error: true, status: 502, body: 'Could not determine user email from token' };
  }
  const domain = email.includes('@') ? email.split('@')[1] : '';

  return {
    error: false,
    userInfo: { email, name: claims.name || email, groups: domain ? [domain] : [] },
    originalPath: safeRedirectPath(stored.originalPath),
  };
};

export { redirectToLogin, handleCallback };
