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

// Closed User Group (CUG) access control.
//
// Reads x-aem-cug-required and x-aem-cug-groups from the origin response headers.
// Groups are matched against the user's email domain (e.g. "adobe.com"): access is
// granted if the domain matches at least one of the comma-separated groups (OR logic).
// x-aem-cug-login-path is intentionally not supported.

const CUG_HEADER_PREFIX = 'x-aem-cug-';

/**
 * @param {Headers} originHeaders origin response headers
 * @param {object|null} session decoded session payload, or null when not logged in
 * @returns {{ action: 'serve'|'serve_private'|'login'|'forbidden' }}
 */
const checkCugAccess = (originHeaders, session) => {
  const required = (originHeaders.get('x-aem-cug-required') || '').trim().toLowerCase();
  if (required !== 'true') {
    return { action: 'serve' };
  }

  if (!session) {
    return { action: 'login' };
  }

  const allowedGroups = (originHeaders.get('x-aem-cug-groups') || '')
    .split(',')
    .map((g) => g.trim().toLowerCase())
    .filter(Boolean);

  if (allowedGroups.length > 0) {
    const userGroups = (session.groups || []).map((g) => String(g).toLowerCase());
    if (!allowedGroups.some((g) => userGroups.includes(g))) {
      return { action: 'forbidden' };
    }
  }

  return { action: 'serve_private' };
};

export { CUG_HEADER_PREFIX, checkCugAccess };
