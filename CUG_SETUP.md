# Setup CUG logic with IMS auth

Plan to implement [Closed User Groups (CUG)](https://www.aem.live/developer/closed-user-groups) for `https://jck-ew1.testaemcloud.com` using the Adobe-managed CDN and this edge function, modelled on the [Akamai reference worker](https://github.com/aemsites/aem-edge-cug/tree/main/workers/akamai/cug-akamai-worker).

## Status

- Phase 1 (prerequisites): done. IMS client ID `aem-sites-fastly-cug`, secrets added, no origin auth token needed.
- Phase 2 (code changes): implemented, unit tests pass, local `serve` smoke-tested.
- Phases 3 to 5: done and verified on https://jck-ew1.testaemcloud.com (2026-12-07):
  - anonymous access to `/members/`, `/members/adobe` and `/members/gmail` redirects to IMS (`private, no-store`);
  - sign-in works, so the CDN forwards the `Cookie` header to the function;
  - protected responses are not cached by the CDN, and an anonymous request after a signed-in one still redirects to IMS;
  - the origin returns the `x-aem-cug-*` headers without BYO headers, and none reach the browser;
  - the header shows the signed-in email, and sign-out clears the cookie and protects the page again;
  - an `@gmail.com` account is allowed on `/members/gmail` and sent to `/403` on `/members/adobe`.

## Architecture

```
Browser → jck-ew1.testaemcloud.com (Adobe CDN)
        → catch-all origin selector → Edge Function
        → fetch → main--jck-ew1--jckautzmann.aem.live   (returns x-aem-cug-* headers)
```

The edge function:

- proxies every request to the Edge Delivery origin;
- enforces CUG from the origin's `x-aem-cug-required` and `x-aem-cug-groups` response headers;
- serves the `/auth/*` routes (Adobe IMS OAuth 2.0 + PKCE login);
- strips all `x-aem-cug-*` headers before responding to the browser.

## Decisions

- `/hello-world` and `/weather` are removed, along with the weather-only config.
- Groups are the user's **email domain** (`user@adobe.com` → `adobe.com`). A user passes if their domain matches at least one entry in `x-aem-cug-groups` (case-insensitive OR).
- `/auth/*` follows the reference implementation:

  | Route | Behaviour |
  |---|---|
  | `/auth/login?redirect=` | Redirects to IMS authorize with PKCE |
  | `/auth/callback` | Exchanges the code, sets the `auth_token` cookie, redirects back |
  | `/auth/logout` | Clears the cookie and redirects to IMS logout |
  | `/auth/me` | Returns JSON, or 401 `{"authenticated":false}` |

- A forbidden user (logged in, wrong group) gets a **302 to `/403`**, as in the reference.
- `x-aem-cug-login-path` is **not supported**. Unauthenticated visitors always go to `/auth/login`. The header (and the sheet's `cug-login-path` column) has no effect, but the header is still stripped from responses.
- Program `p130360` is not a sandbox, so the secrets and configs stores are available.
- This is an Edge Delivery site, so secrets are Cloud Manager **pipeline variables** of type Secret (step **deploy**).
- Origin: `main--jck-ew1--jckautzmann.aem.live` (non-secret config value).

## Differences from the Akamai reference

| Topic | Akamai | This repo |
|---|---|---|
| IMS token exchange | Needs a Property Manager rule (`httpRequest` only reaches the same property) | Direct `fetch()` to IMS |
| Secrets | Bundled `secrets.js` | `secret_default` store via `SecretStoreManager` and `edgeFunctions.yaml` |
| Crypto / `URL` | Polyfills | Native Web Crypto and `URL` |
| Caching | Handled in the worker | Explicit: the outer CDN cache sits in front of the function |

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

Verified on `jck-ew1.testaemcloud.com`: signed-in protected responses were `private, no-store` with 0 CDN hits, an anonymous request right afterwards still redirected to IMS, and publishing a change to a public page refreshed the CDN copy through the function (push invalidation).

## Phase 1: Human prerequisites

| # | Task | Owner |
|---|---|---|
| 1.1 | Create an Adobe IMS OAuth Web App in the Developer Console. Redirect URI: `https://jck-ew1.testaemcloud.com/auth/callback`. Scopes: `openid,AdobeID,email,profile`. Note the client ID and client secret. | Human |
| 1.2 | Add two **secret pipeline variables** to the Edge Delivery config pipeline (this is an Edge Delivery site, so pipeline variables are used, not environment variables): `OAUTH_CLIENT_SECRET` (from 1.1) and `JWT_SECRET` (random, generate with `openssl rand -base64 48`). Type: **Secret**, step applied: **deploy**. See [How to add the secrets](#how-to-add-the-secrets-step-12) below. | Human |
| 1.3 | Confirm whether the origin requires an auth token. If yes, add `ORIGIN_AUTHENTICATION` as a third secret. Default: not needed. | Human |

### How to add the secrets (step 1.2)

Edge Delivery has one config pipeline per program, and `edgeFunctions.yaml` references secrets as `${{NAME}}`. The secret values live in Cloud Manager, never in Git. Add them **before** the config pipeline runs (step 4.2), or the `${{NAME}}` reference fails to resolve.

1. Generate the `JWT_SECRET` value locally: `openssl rand -base64 48` (64 characters; the limit for a secret value is 500).
2. In Cloud Manager, open **Program p130360 > Edge Delivery > Pipelines**. Select the ellipsis (`...`) next to the config pipeline, then **View/Edit variables**.
3. Add `OAUTH_CLIENT_SECRET` (type **Secret**, step **deploy**) with the client secret from step 1.1.
4. Add `JWT_SECRET` (type **Secret**, step **deploy**) with the generated value.
5. Save.

The installed `aio cloudmanager:pipeline:set-variables` command has no flag for the **deploy** step (only build and test services), so use the Cloud Manager UI for these secrets.

`edgeFunctions.yaml` (written by the AI in step 2.10) then references them:

```yaml
secrets:
  - key: OAUTH_CLIENT_SECRET
    value: ${{ OAUTH_CLIENT_SECRET }}
  - key: JWT_SECRET
    value: ${{ JWT_SECRET }}
```

If the program serves several Edge Delivery sites, prefix the pipeline variable names per site (for example `MAIN_JWT_SECRET`), because one pipeline serves all of them. The code then reads the matching key.

## Phase 2: Code changes

| # | Task | Owner |
|---|---|---|
| 2.1 | Remove weather and hello-world: delete `src/weather.js`, the `/`, `/hello-world` and `/weather` branches in `src/index.js`, the Open-Meteo backend and `API_TOKEN` in `fastly.toml`, and the weather docs in the README. | AI |
| 2.2 | In `config/cdn.yaml`, remove the `/weather` request transformation and both path rules. Add one catch-all origin selector to `edgefunction-my-edge-function`. | AI |
| 2.3 | Add `src/lib/session.js`: HS256 JWT sign/verify (Web Crypto), the `auth_token` cookie (`HttpOnly; Secure; SameSite=Lax`, 1h TTL), and a clear-cookie helper. | AI |
| 2.4 | Add `src/lib/oauth.js`: IMS authorization code with PKCE, with the verifier and original URL in a signed `state` JWT (5 min TTL). Token exchange via `fetch`, ID-token parsing, `groups = [email domain]`. | AI |
| 2.5 | Add `src/lib/cug.js`: `checkCugAccess(headers, session)` returns `serve`, `serve_private`, `login` or `forbidden`. Reads only `x-aem-cug-required` and `x-aem-cug-groups`. | AI |
| 2.6 | Add `src/lib/origin.js`: proxy to the origin host, forwarding only `x-forwarded-host`, `user-agent` and `x-aem-request-id`, plus `x-byo-cdn-type: fastly`, `x-push-invalidation: enabled` and `accept-encoding: identity` (as in the [EDS transformer example](https://github.com/adobe/aem-edge-functions-examples/tree/main/examples/edge-delivery-transformer)). Forward no client cookies. The fetch uses `CacheOverride("pass")`. Drop hop-by-hop headers. Strip **all three** `x-aem-cug-*` headers. Sanitise query params for media and `.json`. | AI |
| 2.7 | Rewrite `src/index.js` routing: block `/drafts/*`, then `/auth/*`, then the RUM method check, then RUM and media bypass, then proxy with CUG enforcement. | AI |
| 2.8 | Set `Cache-Control: private, no-store` on protected responses, login redirects and the `/403` redirect. Public pages keep the origin's cache headers. | AI |
| 2.9 | Harden beyond the reference: accept only same-origin relative `redirect` / `originalUrl` values (open-redirect guard); never log tokens or cookies. | AI |
| 2.10 | Update `config/edgeFunctions.yaml`: add the secrets from 1.2 and `configs` for origin host, IMS client ID, redirect URI and scope. | AI |
| 2.11 | Update `fastly.toml` for local `serve`: backends for the origin and IMS, plus dummy local secrets. | AI |
| 2.12 | Add mocha tests in `test/`: CUG decision matrix, case-insensitive domain matching, JWT round-trip/expiry/tampering, PKCE state, redirect validation, stripping of all three `x-aem-cug-*` headers. Run `npm test`. | AI |
| 2.13 | Update the README with a CUG section: architecture, secrets, IMS setup, caching rules, and the note that `cug-login-path` is unsupported. | AI |

Steps 2.3–2.6 are independent. 2.7 depends on them; 2.12 follows the module steps. Code work can start with a placeholder client ID.

## Phase 3: Content and authoring

| # | Task | Owner |
|---|---|---|
| 3.1 | Publish a public `/403` page in the site. It must not be CUG-protected. | Human |
| 3.2 | Create and publish the `closed-user-groups` sheet at the site root. Example rows: `/members/**` with `cug-required=true`; `/partners/**` with `cug-groups=adobe.com`. Leave `cug-login-path` empty. | Human |
| 3.3 | Create at least one public page and one protected test page. | Human |

## Phase 4: Deploy

| # | Task | Owner |
|---|---|---|
| 4.1 | Review and commit the changes. | Human |
| 4.2 | Run the config pipeline in Cloud Manager so the new `cdn.yaml` and `edgeFunctions.yaml` take effect. Do this **before** 4.3 so the secrets exist. | Human |
| 4.3 | Run `aio aem edge-functions build`, then `aio aem edge-functions deploy my-edge-function`. | Human |

## Phase 5: Verification

| # | Task | Owner |
|---|---|---|
| 5.1 | curl checks: public page returns 200 and is cacheable; no `x-aem-cug-*` header in any response; `/members/x` without a cookie gives a 302 to the IMS authorize URL and is `no-store`; `/drafts/x` gives 404; `/auth/me` without a cookie gives 401 JSON. Also confirm the CDN forwards `Cookie` to the function. | AI |
| 5.2 | Complete a real IMS login in a browser. Confirm the protected page returns 200 with `private, no-store`, `/auth/me` shows email and groups, and logout works. | Human |
| 5.3 | Log in with an email domain outside the groups and confirm a 302 to `/403`. | Human |
| 5.4 | Debug failures with `aio aem edge-functions tail-logs my-edge-function`, then fix the code. | AI + Human |

## Risks

- ~~The Adobe CDN might not forward `Cookie` to the function.~~ Verified: it does.
- A protected response without `private, no-store` could be served to other users from the CDN cache. Tests cover this.
- Cached public pages stay public until they expire or are purged after a CUG sheet change.
- Media bypasses auth, as in the reference, so protected media is not secured.
- Local `serve` cannot complete a real IMS login (the `127.0.0.1` redirect URI is not registered), so the full flow is verified only after deployment.
