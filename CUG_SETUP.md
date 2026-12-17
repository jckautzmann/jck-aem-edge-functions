# CUG setup

How to set up Closed User Groups (CUG) for an AEM Edge Delivery site with this edge function. For how it works, see [CUG_DESIGN.md](CUG_DESIGN.md).

Example values below are from `https://jck-ew1.testaemcloud.com` (program `p130360`, origin `main--jck-ew1--jckautzmann.aem.live`).

## 1. Prerequisites

- A non-sandbox Cloud Manager program with an Edge Delivery site, a custom domain, and an Edge Delivery config pipeline. Sandbox programs do not provision the secrets and configs stores.
- The AEM Edge Functions CLI plugin, set up with `aio login` and `aio aem edge-functions setup`.

## 2. Create the IMS OAuth Web App

In the Adobe Developer Console, create an OAuth Web App:

- Redirect URI: `https://<your domain>/auth/callback`
- Scopes: `openid,AdobeID,email,profile`

Note the client ID (here `aem-sites-fastly-cug`) and the client secret.

## 3. Add the secrets

The secret values live in Cloud Manager, never in Git. `edgeFunctions.yaml` references them as `${{NAME}}`. Edge Delivery has one config pipeline per program, so use **pipeline variables**, not environment variables. Add them **before** running the config pipeline, otherwise the reference fails to resolve.

1. Generate the `JWT_SECRET` value: `openssl rand -base64 48` (the limit for a secret value is 500 characters).
2. In Cloud Manager, open **Program > Edge Delivery > Pipelines**. Select the ellipsis (`...`) next to the config pipeline, then **View/Edit variables**.
3. Add `OAUTH_CLIENT_SECRET` (type **Secret**, step **deploy**) with the client secret from step 2.
4. Add `JWT_SECRET` (type **Secret**, step **deploy**) with the generated value.
5. Save.

Use the Cloud Manager UI: `aio cloudmanager:pipeline:set-variables` has no flag for the **deploy** step.

If the program serves several Edge Delivery sites, prefix the variable names per site (for example `MAIN_JWT_SECRET`), because one pipeline serves all of them. The code then has to read the matching key.

## 4. Configure the repository

`config/edgeFunctions.yaml`:

```yaml
kind: "EdgeFunctions"
version: "1"
data:
  functions:
    - name: my-edge-function
  configs:
    - key: ORIGIN_HOST
      value: "main--jck-ew1--jckautzmann.aem.live"
    - key: OAUTH_CLIENT_ID
      value: "aem-sites-fastly-cug"
    - key: OAUTH_REDIRECT_URI
      value: "https://jck-ew1.testaemcloud.com/auth/callback"
    # Keep all IMS endpoints and client credentials in the same environment.
    - key: OAUTH_AUTHORIZE_URL
      value: "https://ims-na1.adobelogin.com/ims/authorize/v2"
    - key: OAUTH_TOKEN_URL
      value: "https://ims-na1.adobelogin.com/ims/token/v3"
    - key: OAUTH_LOGOUT_URL
      value: "https://ims-na1.adobelogin.com/ims/logout/v1"
    - key: OAUTH_SCOPE
      value: "openid,AdobeID,email,profile"
  secrets:
    - key: OAUTH_CLIENT_SECRET
      value: ${{ OAUTH_CLIENT_SECRET }}
    - key: JWT_SECRET
      value: ${{ JWT_SECRET }}
```

| Key | Type | Description |
|---|---|---|
| `ORIGIN_HOST` | config | Edge Delivery origin host, `main--repo--org.aem.live` |
| `OAUTH_CLIENT_ID` | config | IMS OAuth Web App client ID |
| `OAUTH_REDIRECT_URI` | config | `https://<your domain>/auth/callback`, must match the IMS app |
| `OAUTH_SCOPE`, `OAUTH_AUTHORIZE_URL`, `OAUTH_TOKEN_URL`, `OAUTH_LOGOUT_URL` | config, optional | Override the Adobe IMS defaults |
| `OAUTH_CLIENT_SECRET` | secret | IMS client secret |
| `JWT_SECRET` | secret | Random key that signs sessions and the OAuth state |

### Testing with IMS STAGE or PROD

The sample uses IMS PROD by default. To test against IMS STAGE:

1. Replace `OAUTH_AUTHORIZE_URL`, `OAUTH_TOKEN_URL` and `OAUTH_LOGOUT_URL` with the endpoints supplied for your IMS STAGE environment.
2. Set `OAUTH_CLIENT_ID` and the Cloud Manager `OAUTH_CLIENT_SECRET` secret to the corresponding STAGE credentials.
3. Ensure `OAUTH_REDIRECT_URI` is registered for that client and the requested scopes are supported.
4. Deploy the configuration and test login, `/auth/me`, protected-page access and logout using a fresh browser session.

Keep all three endpoints and the client credentials in the same IMS environment. To return to PROD, restore the PROD endpoints and matching credentials, then redeploy.

For local testing, add the same endpoint settings and matching client ID to the local config store in `fastly.toml`, and supply the matching local client secret. Never commit real secrets.

### CDN routing

`config/cdn.yaml` sends all traffic to the edge function. Keep any existing rules and add:

```yaml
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

## 5. Author the content

1. Publish a public `/403` page. A signed-in user outside the allowed groups is sent there, so it must not be protected.
2. Create and publish the `closed-user-groups` sheet at the site root. Example rows:

   | url | cug-required | cug-groups |
   |---|---|---|
   | `/members/**` | `true` | |
   | `/members/adobe` | `true` | `adobe.com` |
   | `/members/gmail` | `true` | `adobe.com,gmail.com` |

   `cug-groups` are **email domains**. Leave `cug-login-path` empty: it is not supported.
3. Create at least one public page and one protected test page.

## 6. Deploy

1. Run the config pipeline in Cloud Manager so `cdn.yaml` and `edgeFunctions.yaml` take effect (after step 3, so the secrets exist).
2. Build and deploy the function:

   ```bash
   aio aem edge-functions build
   aio aem edge-functions deploy my-edge-function
   ```

## 7. Verify

Anonymous checks:

```bash
B=https://<your domain>
curl -sI $B/                      # public page: 200, cacheable
curl -sI $B/members/adobe         # 302 to ims-na1.adobelogin.com, cache-control: private, no-store
curl -s  $B/auth/me               # {"authenticated":false}, 401
curl -sI $B/drafts/x              # 404
```

No response should contain an `x-aem-cug-*` header.

In a browser:

1. Open a protected page and sign in. You should land back on it, and the header should show your email.
2. Open `/auth/me`: it should list your email and your domain as a group.
3. Open a page restricted to another domain: you should be sent to `/403`.
4. Click **Sign out**: the `auth_token` cookie disappears and the protected page redirects to IMS again.
5. To check that protected pages are not cached: with your cookie, request a protected page several times and expect `cache-control: private, no-store` and `MISS` with 0 hits on the last two `x-cache` entries. Then request it without a cookie: it must still redirect to IMS.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| Redirected to IMS again after signing in (loop) | The `auth_token` cookie is not set or not forwarded. Check the `Set-Cookie` header on `/auth/callback` and that the domain matches `OAUTH_REDIRECT_URI`. |
| `/auth/callback` returns 400 `Invalid or expired state` | The login took longer than 5 minutes, or `JWT_SECRET` changed during the login. |
| `/auth/callback` returns 502 | IMS rejected the token exchange: check the client secret and that the redirect URI matches the IMS app exactly. |
| 500 on every page | A config or secret is missing (`Missing config values: …`). Check `edgeFunctions.yaml`, the pipeline variables and the config pipeline run. Use `aio aem edge-functions tail-logs my-edge-function`. |
| Protected page is public | The sheet was not published, the row `url` does not match (it must start with `/`), or an older public copy is still in the CDN cache: purge it. |
| Signed-in user is sent to `/403` | `cug-groups` are email domains (`adobe.com`), not names such as `gold`. |
| No `x-aem-cug-*` headers from the origin | Check the origin directly: `curl -I https://<origin host>/members/adobe`. If they are missing, the sheet is not applied. |
