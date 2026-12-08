# aem-edge-functions-boilerplate

## Introduction

This repository implements **Closed User Groups (CUG)** for an AEM Edge Delivery site served through the Adobe-managed CDN. The edge function proxies every request to the Edge Delivery origin, enforces the `x-aem-cug-*` rules authored in the `closed-user-groups` sheet, and signs users in with Adobe IMS. See [Closed User Groups (CUG)](#closed-user-groups-cug). It also demonstrates:

- Edge Functions service provisioning
- Configurations usage (ConfigStore)
- Secrets usage (SecretStore)
- Logging
- Log Tailing

Functions source code can be found under `./src`, tests can be found under `./test` and are executable through `mocha`.
The service configuration is defined in `config/edgeFunctions.yaml` and CDN routing in `config/cdn.yaml`.

## Setup

### Adobe CLI

First install Adobe CLI (aio) with the following command

```
npm install -g @adobe/aio-cli
```

Next install the aio-cli AEM Edge Functions plugin

```
aio plugins:install @adobe/aio-cli-plugin-aem-edge-functions
```

Finally run the following commands to finish setting up the aio AEM Edge Functions plugin.

```
aio login
aio aem edge-functions setup
```

This command will ask you to login and then to select your environment on which you want to use AEM Edge Functions.

Note: You will need to have the **AEM Administrator Product Profile** in order to be able to deploy code to your edge functions

### Boilerplate

Run the following command from the boilerplate project to setup your machine

```
npm install
```

## Create your edge functions

The first step to create your edge functions is to ensure that you have setup a configuration pipeline for your environment in Cloud Manager. If it is not the case, please follow this [documentation](https://experienceleague.adobe.com/en/docs/experience-manager-cloud-service/content/operations/config-pipeline) to create your configuration pipeline.

In case you are using a RDE, you can deploy your configuration using the command `aio aem:rde:install -t env-config ./config`.

Edge Functions creation is done via configuration file, you will need to create a YAML file (eg. edgeFunctions.yaml) with the following configuration:

```
kind: "EdgeFunctions"
version: "1"
data:
  functions:
    - name: my-edge-function
  # Uncomment to enable configs
  # configs:
  #   - key: LOG_LEVEL
  #     value: debug
  # Uncomment to enable secrets
  # secrets:
  #   - key: API_TOKEN
  #     value: ${{ API_TOKEN_SECRET }}
  # Uncomment to enable a KV store
  # kvs: true
```

The configuration is composed of:

- **functions**: contains a list of edge functions, where a function is composed of a **name** and a set of **origins**. The function name must be at most **30 characters** long, start with a lowercase letter, end with a lowercase letter or digit, and contain only lowercase letters, digits, and hyphens. The default limit is 1 function for AEM as a Cloud Service environments and 3 for Edge Delivery Services sites.
- **configs**: contains a key/value configs arrays that will be exposed to all your edge functions
- **secrets**: contains a key/value secrets arrays that will be exposed to all your edge functions
- **kvs**: when set to `true`, provisions an empty KV store named `kv_default` that all your edge functions can read from and write to at runtime

Additionally, you will need to define routing rules in your CDN configuration file (eg. cdn.yaml) using CDN origin selectors rules:

```
kind: 'CDN'
version: '1'
data:
  originSelectors:
    rules:
      - name: route-all-to-edge-function
        when: { reqProperty: path, like: "*" }
        action:
          type: selectAemOrigin
          originName: edgefunction-my-edge-function
```

**Note**: If you already have a CDN configuration file, just add the origin selectors rules to your existing configuration

The origin selector rule enables you to route your traffic to your edge functions under your own conditions (such as routing a specific domain or only under a certain path). See [official documentation](https://experienceleague.adobe.com/en/docs/experience-manager-cloud-service/content/implementing/content-delivery/cdn-configuring-traffic#origin-selectors) to learn more about Origin Selector.

Once you have created your configuration, you will need to commit your changes to your Git Repository and trigger the configuration pipeline. Once the configuration pipeline succeeds, your edge function serves the traffic of your domain (for debugging, it is also reachable at *edgefunction-pXXXXX-dYYYYY-my-edge-function.adobeaemcloud.com*).

## Closed User Groups (CUG)

The edge function restricts access to pages of the Edge Delivery site according to the [closed user groups](https://www.aem.live/developer/closed-user-groups) authored in the `closed-user-groups` sheet. The full documentation is in [CUG_DESIGN.md](CUG_DESIGN.md) (how it works) and [CUG_SETUP.md](CUG_SETUP.md) (how to set it up).

```
Browser → Adobe CDN → Edge Function → Edge Delivery origin (returns x-aem-cug-* headers)
```

For every request, the edge function:

1. fetches the page from the Edge Delivery origin (`ORIGIN_HOST`), without forwarding cookies;
2. reads `x-aem-cug-required` and `x-aem-cug-groups` from the origin response;
3. serves the page, redirects an anonymous visitor to Adobe IMS, or redirects a visitor outside the groups to `/403`;
4. removes every `x-aem-cug-*` header from the response.

Groups are matched against the **email domain** of the signed-in user (`jane@adobe.com` belongs to `adobe.com`); access is granted when the domain matches at least one group in `x-aem-cug-groups`. The `x-aem-cug-login-path` header (the sheet's `cug-login-path` column) is **not supported** and is ignored.

Authentication endpoints:

| Route | Behaviour |
|-------|-----------|
| `/auth/login?redirect=<path>` | Starts the Adobe IMS OAuth 2.0 + PKCE login. Only same-origin paths are accepted as `redirect`. |
| `/auth/callback` | OAuth redirect URI. Exchanges the code and sets the `auth_token` cookie (signed JWT, 1 hour, `HttpOnly; Secure; SameSite=Lax`). |
| `/auth/logout` | Clears the cookie and redirects to the IMS logout. |
| `/auth/me` | Returns `{ authenticated, email, name, groups }` as JSON, or 401. |

Other behaviour: `/drafts/*` returns 404, RUM and media requests bypass authentication, and only `GET`, `HEAD` and `OPTIONS` (plus `POST` for RUM) are accepted. A forbidden visitor is redirected to `/403`, which must be a public page of the site.

### Configuration

Non-secret settings are `configs` in `config/edgeFunctions.yaml`:

| Key | Value |
|-----|-------|
| `ORIGIN_HOST` | Edge Delivery origin host, e.g. `main--repo--org.aem.live` |
| `OAUTH_CLIENT_ID` | Adobe IMS OAuth Web App client ID |
| `OAUTH_REDIRECT_URI` | `https://<your domain>/auth/callback` (must be registered on the IMS client) |

Optional overrides, defaulting to Adobe IMS: `OAUTH_SCOPE`, `OAUTH_AUTHORIZE_URL`, `OAUTH_TOKEN_URL`, `OAUTH_LOGOUT_URL`.

Secrets are Cloud Manager **pipeline variables** of type *Secret* (step *deploy*), referenced from `edgeFunctions.yaml`: `OAUTH_CLIENT_SECRET` (IMS client secret) and `JWT_SECRET` (random string of at least 32 bytes, e.g. `openssl rand -base64 48`). Add them before running the configuration pipeline.

### Caching

Responses that depend on the visitor are never cacheable: protected pages are served with `Cache-Control: private, no-store` (the origin's `Surrogate-Control` and `Surrogate-Key` are removed), and all `/auth/*` responses and login/403 redirects are `private, no-store`. Public pages keep the origin's cache headers, so the CDN caches them. After changing the `closed-user-groups` sheet, previously cached public copies of a page stay public until they expire or are purged.

The edge function fetches the origin with `CacheOverride("pass")`, so the CUG headers are always fresh.

### Local run

`aio aem edge-functions serve` uses the local config and secrets of `fastly.toml`. Public pages and `/auth/*` redirects work locally; a full IMS login does not, because `http://127.0.0.1:7676/auth/callback` is not a registered redirect URI.

## Build

The following command will package your edge function code for deployment to your edge function service.

```
aio aem edge-functions build
```

## Deploy

The following command will deploy your package to your edge function. You will have to set the argument function-name to the name you gave your function in the edge function configuration file.

```
aio aem edge-functions deploy <function-name>
```

## Local run

The following command will run your edge function code locally and exposed a server at `http://127.0.0.1:7676`

```
aio aem edge-functions serve
```

You can learn more about what is supported by Local runtime on [Fastly documentation](https://www.fastly.com/documentation/reference/cli/compute/serve/).

## Test

The following command will execute tests using `mocha`.

```
npm run test
```

## Remote debugging

Adobe Managed CDN only offers remote logging as a way to debug your program. The following command will tail your edge function standard output. You will be able to get runtime console.log from your edge function  directly in your terminal. You will have to set the argument function-name to the name you gave your function in the edge function configuration file.

```
aio aem edge-functions tail-logs <function-name>
```

## List Edge Functions

To list all Edge Functions configured for your environment:

```
aio aem edge-functions list
```

This displays a table with the name, active package ID, and timestamps of all available Edge Functions.

## Configuration

### Origins

Adobe Managed CDN allows edge function to access any origins by default. In case you want to restrict access to only defined origins (see [Fastly Documentation](https://js-compute-reference-docs.edgecompute.app/docs/fastly:backend/enforceExplicitBackends)), you will need to define your origins in your edge functions definition (in the edge function configuration file) as an array of origins similar to the [CDN Origin Selectors feature](https://experienceleague.adobe.com/en/docs/experience-manager-cloud-service/content/implementing/content-delivery/cdn-configuring-traffic#origin-selectors).

Given the following configuration

```
origins:
  - name: my-origin-name
    domain: example.com
```

you will be able to select the origin to use for your request as follow

```
const request = new Request("https://example.com/test");
const response = await fetch(request, { backend: "my-origin-name" });
```

> **Note:** Service stores (`configs`, `secrets`, and `kvs`) are not available in [sandbox programs](https://experienceleague.adobe.com/en/docs/experience-manager-cloud-service/content/implementing/using-cloud-manager/programs/introduction-sandbox-programs). Edge function services themselves run normally on sandbox environments — only the stores are not provisioned.

### Edge Function Environment Configuration

Adobe Managed CDN allows you to use environment variable in your code through config store. Those environment variables can be defined in the edge functions configuration file under configs as an array of objects containing a key and a value fields.

Given the following configuration

```
configs:
  - key: LOG_LEVEL
    value: DEBUG
```

you will be able to get your environment variable as follow

```
import { ConfigStore } from "fastly:config-store";
...
const config = new ConfigStore('config_default');
const logLevel = config.get('LOG_LEVEL') || 'info';
```

**Notes:**
- The config store will always be named config_default
- key name are case-sensitive
- The config store is shared between all your edge functions

### Edge Function Secrets

Adobe Managed CDN allows you to use secrets in your code through secret store. Those secrets can be defined in the edge functions configuration file under secrets as an array of objects containing a key and a value fields. Note that the value field **does not** contain the secret, but a reference to the secret (${{SECRET_REFERENCE}}). The secret needs to be defined in Cloud Manager as described in this [documentation](https://experienceleague.adobe.com/en/docs/experience-manager-cloud-service/content/operations/config-pipeline#secret-env-vars).

Given the following configuration

```
secrets:
  - key: API_TOKEN
    value: ${{ API_TOKEN_SECRET }}
```

you will be able to get your secret using the secret manager class available in the boilerplate. Secrets get be retrieved as follow

```
import { SecretStoreManager } from "./lib/config";
...
const apiToken = await SecretStoreManager.getSecret('API_TOKEN');
```

**Notes:**
- The secret store will always be named secret_default
- key name are case-sensitive
- **Secrets are immutable**
- The secret store is shared between all your edge functions

### Edge Function KV Store

Adobe Managed CDN allows you to read and write arbitrary key-value data at runtime through a KV store. To enable it, set `kvs: true` in the edge functions configuration file:

```
kvs: true
```

This provisions an empty KV store named `kv_default`. You can interact with the store from your edge function code using the [Fastly KV Store API](https://js-compute-reference-docs.edgecompute.app/docs/fastly:kv-store/KVStore):

```
import { KVStore } from "fastly:kv-store";
...
const kv = new KVStore('kv_default');

// Read a value
const entry = await kv.get('visit-count');
const count = entry ? Number(await entry.text()) : 0;

// Write a value
await kv.put('visit-count', String(count + 1));
```

**Notes:**
- The KV store will always be named kv_default
- The KV store is empty at provision time; populate it at runtime via the Fastly KV Store API (declarative key/value entries in `edgeFunctions.yaml` are not supported)
- The KV store is shared between all your edge functions

### Logging

AEM Edge Functions is compatible with the [log forwarding feature](https://experienceleague.adobe.com/en/docs/experience-manager-cloud-service/content/implementing/developing/log-forwarding).

You can define your logging configuration as follow (create a logForwarding.yaml file next to the edgeFunctions.yaml)

```
kind: "LogForwarding"
version: "1"
data:
  splunk:
    default:
      enabled: true
      host: "splunk-host.example.com"
      token: "${{SPLUNK_TOKEN}}"
      index: "AEMaaCS"
```

and use the logger in your code as follow:

```
import { Logger } from "fastly:logger";
...
const logger = new Logger("customerSplunk");
logger.log(JSON.stringify({
  method: event.request.method,
  url: event.request.url
}));
```

## Caching

AEM Edge Functions sit between the CDN and the origin. There are **two distinct caches** in the request flow:

```
Browser → AEM CDN (CDN Cache) → AEM Edge Functions (Fetch Cache) → Origin
```

| Cache | What it caches | Influenced by | How to purge |
|-------|---------------|---------------|--------------|
| **CDN Cache** | The Edge Function's response to the browser | Response headers set by the Edge Function (`Cache-Control`, `Surrogate-Control`, `Surrogate-Key`) | [CDN Cache Purge API](https://experienceleague.adobe.com/en/docs/experience-manager-cloud-service/content/implementing/content-delivery/cdn-cache-purge) |
| **Edge Function Fetch Cache** | The origin's response to `fetch()` calls within the Edge Function, **and** any data stored via the Core Cache API | Origin response headers or [`CacheOverride`](https://js-compute-reference-docs.edgecompute.app/docs/fastly:cache-override/CacheOverride/) on fetch calls; surrogate keys assigned programmatically for Core Cache entries | `aio aem edge-functions purge-cache` CLI command or `purgeSurrogateKey()` |

### CDN Cache (Outer)

The CDN cache sits between the browser and the Edge Function. It caches the Edge Function's **response**. You control its behavior by setting standard HTTP cache headers on your Edge Function responses:

```javascript
return new Response(body, {
  headers: {
    'Surrogate-Key': 'page-home product-123',
    'Cache-Control': 'public, max-age=3600'
  }
});
```

Multiple surrogate keys are separated by spaces. These surrogate keys can be used to purge the CDN cache using the [CDN Cache Purge API](https://experienceleague.adobe.com/en/docs/experience-manager-cloud-service/content/implementing/content-delivery/cdn-cache-purge).

#### Varying the CDN Cache Key

By default the CDN caches a response under its URL, so the same URL returns the same cached content for every visitor. When a response depends on a request attribute — for example the caller's IP-based location — cache it *per that attribute* rather than disabling caching with `skipCache: true`. Fold the attribute into the URL with a CDN [request transformation](https://experienceleague.adobe.com/en/docs/experience-manager-cloud-service/content/implementing/content-delivery/cdn-configuring-traffic#request-transformations) so it becomes part of the cache key:

```yaml
requestTransformations:
  rules:
    - name: add-client-ip-to-path
      when: { reqProperty: path, equals: "/geo-content" }
      actions:
        - type: set
          queryParam: ip
          value: { reqProperty: clientIp }
```

The function reads the value from the query parameter (`new URL(req.url).searchParams.get("ip")`) instead of the `X-Forwarded-For` header. Each distinct client IP then gets its own cache entry, so repeat requests are served from the CDN cache for the response's `Cache-Control: max-age` without re-invoking the Edge Function. This does not apply to the CUG responses of this repository, which must never be cached (see [Closed User Groups](#closed-user-groups-cug)).

### Edge Function Fetch Cache (Inner)

The Edge Function fetch cache sits between the Edge Function and the origin. It caches the **origin's response** to `fetch()` calls made within your Edge Function code. It also holds any data your code stores via the **Core Cache API** or **Simple Cache API**.

This cache is influenced by:
- The origin's response headers (e.g., `Cache-Control` returned by the origin)
- The [`CacheOverride`](https://js-compute-reference-docs.edgecompute.app/docs/fastly:cache-override/CacheOverride/) option on your fetch calls
- Surrogate keys assigned programmatically when writing to the Core Cache API

> **Important:** The `Surrogate-Key` header you set on your Edge Function's *outgoing response* to the browser controls the **outer CDN cache**, not this inner cache. Surrogate keys for the inner cache come from the origin's `Surrogate-Key` response header or from keys you assign when writing to the Core Cache API.

To cache origin responses for a specific duration:

```javascript
import { CacheOverride } from "fastly:cache-override";

const response = await fetch(request, {
  backend: "my-origin",
  cacheOverride: new CacheOverride({ ttl: 300 })
});
```

To bypass the fetch cache entirely and always fetch from the origin, use `pass` mode:

```javascript
import { CacheOverride } from "fastly:cache-override";

const response = await fetch(request, {
  backend: "my-origin",
  cacheOverride: new CacheOverride({ mode: "pass" })
});
```

### Purging the Edge Function Fetch Cache

The `purge-cache` CLI command purges the **Edge Function fetch cache** (the origin responses cached within the Edge Function). It does **not** purge the outer CDN cache.

```
# Purge by surrogate key
aio aem edge-functions purge-cache <function-name> --surrogateKey my-page-key

# Purge multiple surrogate keys
aio aem edge-functions purge-cache <function-name> -k key1 -k key2

# Purge all cached content (use with caution)
aio aem edge-functions purge-cache <function-name> --all

# Soft purge (stale content served while revalidating)
aio aem edge-functions purge-cache <function-name> --surrogateKey my-key --soft
```

You can also purge surrogate keys programmatically from within your Edge Function code using the [`purgeSurrogateKey`](https://js-compute-reference-docs.edgecompute.app/docs/fastly:compute/purgeSurrogateKey) function:

```javascript
import { purgeSurrogateKey } from "fastly:compute";

// Hard purge (immediate removal)
purgeSurrogateKey("my-page-key");

// Soft purge (retain stale entries for revalidation)
purgeSurrogateKey("my-page-key", true);
```

### Purging the CDN Cache

To purge the outer CDN cache (the Edge Function's response cached at the CDN layer), use the [CDN Cache Purge API](https://experienceleague.adobe.com/en/docs/experience-manager-cloud-service/content/implementing/content-delivery/cdn-cache-purge). This is the same purge mechanism used for all AEM Cloud Service content cached at the CDN.

In the AEM as a Cloud Service architecture, Edge Functions receive traffic from the CDN via [origin selectors](https://experienceleague.adobe.com/en/docs/experience-manager-cloud-service/content/implementing/content-delivery/cdn-configuring-traffic#origin-selectors). The complete request flow is:

```
Client → AEM CDN (VCL) → Origin Selector → Edge Function → Origin
```

The CDN caches the final response returned by the Edge Function. A CDN purge clears **only** that outer cached response — it has no effect on the Edge Function's internal caches. Similarly, the `purge-cache` command clears **only** the Edge Function's internal caches — it does not clear the CDN cache.

> **Coordinating purges across both layers:** Because the Edge Function sits behind the CDN as a backend origin (reachable through origin selectors), these two caches operate independently:
>
> 1. Purging only the CDN cache causes the next request to invoke the Edge Function via the origin selector. If the Edge Function's fetch cache still holds stale data, it will return old content — which the CDN then caches again.
> 2. Purging only the Edge Function cache clears internal state, but the CDN continues serving its previously cached copy until it expires or is separately purged.
>
> **Best practice:** When underlying data changes, purge **both** caches — use the CDN Cache Purge API for the outer layer and `purge-cache` (or `purgeSurrogateKey()`) for the inner Edge Function layer. Using consistent surrogate keys across both layers simplifies coordinated invalidation.

## References

https://www.fastly.com/documentation/guides/compute/