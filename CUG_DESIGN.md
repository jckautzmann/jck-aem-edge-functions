# CUG design

How [Closed User Groups (CUG)](https://www.aem.live/developer/closed-user-groups) are enforced for an AEM Edge Delivery site on the Adobe-managed CDN, using this edge function. The design follows the [Akamai reference worker](https://github.com/aemsites/aem-edge-cug/tree/main/workers/akamai/cug-akamai-worker). To set it up on a site, see [CUG_SETUP.md](CUG_SETUP.md).

## Architecture

```
Browser → Adobe CDN (jck-ew1.testaemcloud.com)
        → catch-all origin selector → Edge Function
        → fetch → main--jck-ew1--jckautzmann.aem.live   (returns x-aem-cug-* headers)
```

The edge function:

- proxies every request to the Edge Delivery origin;
- enforces CUG from the origin's `x-aem-cug-required` and `x-aem-cug-groups` response headers;
- serves the `/auth/*` routes (Adobe IMS OAuth 2.0 + PKCE login);
- strips all `x-aem-cug-*` headers before responding to the browser.

## Request handling

Requests are handled in this order (`src/handler.js`):

1. `/drafts/*` returns 404.
2. `/auth/*` routes:

   | Route | Behaviour |
   |---|---|
   | `/auth/login?redirect=` | Redirects to IMS authorize with PKCE. Only same-origin paths are accepted as `redirect`. |
   | `/auth/callback` | Exchanges the code, sets the `auth_token` cookie (signed JWT, 1 hour, `HttpOnly; Secure; SameSite=Lax`), redirects back to the original path |
   | `/auth/logout` | Clears the cookie and redirects to IMS logout |
   | `/auth/me` | Returns `{ authenticated, email, name, groups }`, or 401 `{"authenticated":false}` |

3. RUM requests are proxied without auth. Only `GET`, `POST` and `OPTIONS` are accepted.
4. Methods other than `GET`, `HEAD` and `OPTIONS` return 405.
5. Media requests are proxied without auth.
6. Everything else is fetched from the origin and the CUG decision is applied:

   | Origin headers | Session | Result |
   |---|---|---|
   | `x-aem-cug-required` not `true` | any | Page served as returned by the origin |
   | `x-aem-cug-required: true` | none or invalid | 302 to the IMS login (the original path is kept in the OAuth `state`), `private, no-store` |
   | `x-aem-cug-required: true`, no `x-aem-cug-groups` | valid | Page served, `private, no-store` |
   | `x-aem-cug-required: true`, `x-aem-cug-groups` set | valid, group matches | Page served, `private, no-store` |
   | `x-aem-cug-required: true`, `x-aem-cug-groups` set | valid, no group matches | 302 to `/403`, `private, no-store` |

## Decisions

- Groups are the user's **email domain** (`user@adobe.com` → `adobe.com`). A user passes if their domain matches at least one entry in `x-aem-cug-groups` (case-insensitive OR).
- A forbidden user (signed in, wrong group) gets a **302 to `/403`**. The `/403` page must be public.
- `x-aem-cug-login-path` is **not supported**. Unauthenticated visitors always go to the IMS login. The header (and the sheet's `cug-login-path` column) has no effect, but the header is still stripped from responses.
- The session is a signed JWT in a cookie, so no server-side state is needed. The PKCE verifier and original path travel in the signed OAuth `state` (5 minute TTL).
- The function forwards no client cookies or credentials to the origin.
- Media requests bypass authentication, so protected media is not secured.

## Comparison with Edge OIDC

The Edge OIDC implementation checks authentication at the CDN **before the cache lookup**, allowing authenticated requests to use the CDN cache. It is less flexible than this implementation: it supports authentication (whether a visitor is signed in), but not authorization based on groups.

This CUG implementation supports both authentication and per-page group authorization through `x-aem-cug-required` and `x-aem-cug-groups`. The trade-off is that its checks run in the edge function **after the CDN cache lookup**, so protected responses must not be cached by that CDN.

## How caching works

```
Browser → AEM CDN (caches public responses only) → Edge Function (no cache of its own) → Edge Delivery origin (caches)
```

The edge function sits between a caching CDN and the origin. It decides access on **every** request the CDN does not answer itself. The CDN decides per response whether to store it, based on the headers the **edge function** sets, so those headers are what make CUG safe.

| Layer | Public pages | Protected pages (`x-aem-cug-required: true`) | `/auth/*`, login and `/403` redirects |
|---|---|---|---|
| AEM CDN (outer) | Cached, following the origin's `Cache-Control` / `Surrogate-Control` / `Surrogate-Key`, which the function passes through | **Never stored**: the function sets `Cache-Control: private, no-store` and removes `Surrogate-Control` and `Surrogate-Key` | **Never stored**: the function sets `private, no-store` |
| Edge Function fetch cache (inner) | Not used: the origin is fetched with `CacheOverride("pass")` | Not used | Not applicable |
| Edge Delivery origin | Caches HTML (shared by all visitors, includes the `x-aem-cug-*` headers) | Same | Not applicable |

Who sets what: the edge function (`privateResponse()` in `src/handler.js`) sets the headers on its own response to the CDN. For protected pages it rewrites the origin's response. For `/auth/*`, the IMS login redirect and the `/403` redirect it builds the response itself, so the origin is not involved. For public pages it leaves the origin's cache headers untouched.

Why this is safe:

- The origin response is the same for every visitor, because the function forwards no cookies or credentials to the origin. Authentication is decided by the function after the fetch, not by the origin.
- The function marks protected responses `private, no-store` and removes `Surrogate-Control` / `Surrogate-Key`, which the CDN would otherwise honour. Visitor-specific responses therefore never enter a shared cache.
- The function does not cache the origin response itself, because Edge Delivery push invalidation only purges the AEM CDN, not the function's fetch cache. The function sends `x-push-invalidation: enabled` so the origin invalidates the CDN copies of public pages.
- `x-aem-cug-*` headers are stripped from every response, so they are never cached or exposed.

What this means in practice:

- Public pages are served from the CDN cache, and Edge Delivery push invalidation keeps them fresh.
- Every request for a protected page reaches the function and the origin. The origin's own cache makes the fetch cheap, but there is no CDN cache for those paths. This cost is inherent: a shared cache cannot validate a session or a group.
- A page that was public and is later protected in the `closed-user-groups` sheet can stay public in the CDN cache until it expires (`max-age=7200`) or is invalidated. Purge it with the [CDN cache purge API](https://experienceleague.adobe.com/en/docs/experience-manager-cloud-service/content/implementing/content-delivery/cdn-cache-purge) when protecting an existing page.
- The reverse (protected to public) takes effect immediately, since protected pages were never cached.

Reading `x-cache` when testing: the entries are one per hop and the last one is closest to the browser. The first entries come from the `aem.live` origin, because the function passes its `x-cache` headers through. A protected page should show `MISS` with 0 hits on the last two (Adobe CDN) entries, while a public page ends in `HIT` with a rising `age`.

## Code map

| File | Role |
|---|---|
| `src/index.js` | Fastly entry point: loads settings and secrets, calls the handler, logs |
| `src/handler.js` | Routing, `/auth/*`, CUG decision, cache headers (`privateResponse()`) |
| `src/lib/cug.js` | `checkCugAccess()`: returns `serve`, `serve_private`, `login` or `forbidden` |
| `src/lib/session.js` | HS256 JWT sign and verify (Web Crypto), `auth_token` cookie |
| `src/lib/oauth.js` | IMS authorization code flow with PKCE, token exchange, email-domain groups |
| `src/lib/origin.js` | Origin proxy: forwarded headers, hop-by-hop and `x-aem-cug-*` stripping |
| `src/lib/utils.js` | Query sanitising, media and RUM detection, same-origin redirect guard |
| `src/lib/config.js` | Reads `configs` (config store) and `secrets` (secret store) |
| `test/` | Unit tests (`npm test`) for the pure modules and the handler |

## Verification

Verified on `https://jck-ew1.testaemcloud.com` (2026-12-07):

- Anonymous access to `/members/`, `/members/adobe` and `/members/gmail` redirects to IMS (`private, no-store`).
- Sign-in works, so the CDN forwards the `Cookie` header to the function.
- Protected responses are `private, no-store` with 0 CDN hits, and an anonymous request right afterwards still redirects to IMS.
- Publishing a change to a public page refreshes the CDN copy through the function (push invalidation).
- The origin returns the `x-aem-cug-*` headers without BYO headers, and none reach the browser.
- The header shows the signed-in email, and sign-out clears the cookie and protects the page again.
- An `@gmail.com` account is allowed on `/members/gmail` and sent to `/403` on `/members/adobe`.

## Known limits

- **Public-to-protected transitions:** an already-cached public copy may remain accessible until it expires or is purged, even after the page is marked as protected in the sheet.
- **Origin traffic:** protected responses are not cached by the AEM CDN, so every request invokes the edge function and fetches from the `aem.live` origin with `CacheOverride("pass")`. High traffic could encounter origin rate limits, even when Edge Delivery serves the content from its own cache.
  - [Edge Delivery delivery rate limits](https://www.aem.live/docs/limits) allow **200 requests per second from a single IP address to a specific `aem.live` or `aem.page` hostname**; excess requests receive HTTP 429. The public docs do not specify how requests from Adobe-managed Edge Functions are attributed to IP addresses or whether exceptions apply. Confirm the applicable limits and egress-IP aggregation with the Edge Delivery team before a high-traffic rollout; the docs note that limits can often be raised per customer.
- Media bypasses authentication, so protected media is not secured.
- `x-aem-cug-login-path` is ignored.
- Local `serve` cannot complete a real IMS login (the `127.0.0.1` redirect URI is not registered), so the full flow is only testable after deployment.
- The function passes the origin's `x-cache`, `x-served-by` and `x-timer` headers to browsers.
