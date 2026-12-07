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

const getExtension = (path) => {
  const basename = path.split('/').pop();
  const pos = basename.lastIndexOf('.');
  return (basename === '' || pos < 1) ? '' : basename.slice(pos + 1);
};

const isMediaRequest = (pathname) => /\/media_[0-9a-f]{40,}[/a-zA-Z0-9_-]*\.[0-9a-z]+$/.test(pathname);

const isRUMRequest = (pathname) => /\/\.(rum|optel)\/.*/.test(pathname);

/**
 * Sanitize query params per resource type to prevent cache pollution.
 * Returns the sanitized query string including the leading '?', or ''.
 */
const sanitizeSearchParams = (pathname, search) => {
  if (!search) return '';
  const params = new URLSearchParams(search);

  if (isMediaRequest(pathname)) {
    for (const key of [...params.keys()]) {
      if (!['format', 'height', 'optimize', 'width'].includes(key)) {
        params.delete(key);
      }
    }
  } else if (getExtension(pathname) === 'json') {
    for (const key of [...params.keys()]) {
      if (!['limit', 'offset', 'sheet'].includes(key)) {
        params.delete(key);
      }
    }
  } else {
    return '';
  }

  params.sort();
  const result = params.toString();
  return result ? `?${result}` : '';
};

/**
 * Only same-origin relative paths are allowed as post-login redirect targets,
 * which prevents open redirects. Anything else falls back to '/'.
 */
const safeRedirectPath = (candidate) => {
  if (typeof candidate !== 'string' || !candidate.startsWith('/')) return '/';
  // '//host' and '/\host' are interpreted by browsers as protocol-relative URLs
  if (candidate.startsWith('//') || candidate.includes('\\') || /[\u0000-\u001f]/.test(candidate)) return '/';
  return candidate;
};

export {
  getExtension,
  isMediaRequest,
  isRUMRequest,
  sanitizeSearchParams,
  safeRedirectPath,
};
