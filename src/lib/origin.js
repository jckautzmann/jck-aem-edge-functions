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

import { CUG_HEADER_PREFIX } from './cug.js';
import { sanitizeSearchParams } from './utils.js';

const SKIP_RESPONSE_HEADERS = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailers', 'transfer-encoding',
  'host', 'content-length', 'vary',
  'age', 'x-robots-tag',
]);

/**
 * Copies the origin response headers, dropping hop-by-hop headers and every
 * x-aem-cug-* header so that CUG rules never leak to the browser.
 */
const buildResponseHeaders = (originHeaders) => {
  const result = new Headers();
  for (const [name, value] of originHeaders) {
    if (!SKIP_RESPONSE_HEADERS.has(name) && !name.startsWith(CUG_HEADER_PREFIX)) {
      result.append(name, value);
    }
  }
  return result;
};

// Request headers forwarded to the origin. Cookies and credentials are deliberately not included.
const FORWARDED_REQUEST_HEADERS = ['x-forwarded-host', 'user-agent', 'x-aem-request-id'];

/**
 * Proxies the request to the Edge Delivery origin. Client cookies and credentials are
 * never forwarded, so origin responses stay identical (and cacheable) across visitors.
 * @param {object} [fetchOptions] extra fetch options (e.g. a cacheOverride on Fastly)
 * @returns {Promise<{ response: Response, originHeaders: Headers }>}
 */
const proxyToOrigin = async (req, url, settings, fetchFn = fetch, fetchOptions = {}) => {
  const search = sanitizeSearchParams(url.pathname, url.search);
  const originUrl = `https://${settings.ORIGIN_HOST}${url.pathname}${search}`;

  const headers = new Headers();
  FORWARDED_REQUEST_HEADERS.forEach((name) => {
    const value = req.headers.get(name);
    if (value !== null) headers.set(name, value);
  });
  if (!headers.has('x-forwarded-host')) {
    headers.set('x-forwarded-host', new URL(settings.OAUTH_REDIRECT_URI).host);
  }
  headers.set('x-byo-cdn-type', 'fastly');
  headers.set('x-push-invalidation', 'enabled');
  headers.set('accept-encoding', 'identity');

  const init = { ...fetchOptions, method: req.method, headers };
  if (req.method === 'POST') {
    const contentType = req.headers.get('content-type');
    if (contentType) headers.set('content-type', contentType);
    init.body = await req.arrayBuffer();
  }

  const originResp = await fetchFn(originUrl, init);
  const headersOut = buildResponseHeaders(originResp.headers);

  if (originResp.status === 301 && url.search) {
    const location = originResp.headers.get('location');
    if (location && !location.includes('?')) {
      headersOut.set('location', `${location}${url.search}`);
    }
  }

  return {
    response: new Response(originResp.body, { status: originResp.status, headers: headersOut }),
    originHeaders: originResp.headers,
  };
};

export { buildResponseHeaders, proxyToOrigin };
