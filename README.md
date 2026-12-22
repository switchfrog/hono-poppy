# hono-poppy

Publish [Poppy 1.0](https://personalagentprotocol.org/docs/1.0/spec) discovery in Hono 4 or 5.

```sh
npm install hono-poppy
```

Register once on the root app, after CORS and security headers but **before** auth, redirects, `appendTrailingSlash()`, `etag()`, caching or SPA fallbacks:

```ts
import { Hono } from "hono";
import { poppy } from "hono-poppy";

const app = new Hono();
app.use(poppy({ organization: { name: "Example", domain: "example.com" } }));

export default app;
```

### Check locally

On the current `create-hono` Cloudflare Workers template, add `server: { allowedHosts: ["example.com"] }` inside `defineConfig()` in `vite.config.ts`. Start `npm run dev` (`cf dev`) and send the configured host:

```sh
curl -i -H 'Host: example.com' http://127.0.0.1:5173/.well-known/poppy.json
curl -i -H 'Host: example.com' http://127.0.0.1:5173/.well-known/oauth-protected-resource
```

Expect **200 JSON** with `web: {}` (guest browsing), then **404 JSON** (no issuer). Use the port your server printed: usually 5173 for Vite, 8787 for Wrangler, 3000 for Node. Plain `localhost` is not your configured domain. Deploy over HTTPS and run the [Company validator](https://github.com/personal-agent-protocol/personal-agent-protocol/tree/main/kit/company/validate) with `survey https://example.com` for a read-only check.

**Already serving OAuth metadata?** Set `manageOAuthRoute: false` to leave that path, including its access and cache policy, to your application. Otherwise the middleware claims it even without an issuer: a 200 HTML fallback breaks discovery.

## Options

| `poppy()` option | Type | Default |
| --- | --- | --- |
| `organization` | `{ name: string; domain: string; logo_uri?: string }` | Required |
| `hosts` | `string[]` | `[organization.domain]` |
| `enabled` | `boolean` | `true` |
| `manageOAuthRoute` | `boolean` | `true` |
| `web` | `{ disabled?: boolean; unscoped?: boolean; browser_session_endpoint?: string }` | `{}` |
| `apis` | `{ type: "openapi" \| "mcp"; url: string; description: string }[]` | Omitted |
| `oauth` | `issuer` plus optional `disabled`, `scopes_supported`, `scopes`, `scope_hints` (below) | Omitted |

All declarations are public. Use absolute HTTPS URLs without credentials, `:443`, fragments or dot segments. Invalid options throw at registration.

## Hosts and deployment

`hosts` replaces the default with exact DNS names, including non-default ports (`shop.example.com:8443`). Each host gets its own `organization.domain` and OAuth `resource`. Preserve the request URL and matching `Host` or `:authority`; `X-Forwarded-Host` is ignored.

Worker bindings override `process.env`, then options, per key. Pick the example for your runtime:

**Cloudflare CLI** — import `bindings` from `cf/config` and add this inside `worker.env` in `cloudflare.config.ts`:

```ts
POPPY_HOSTS: bindings.json(["shop.example.com", "shop.example.org"]),
```

**Wrangler** — in `wrangler.jsonc`:

```json
{
  "vars": { "POPPY_HOSTS": ["shop.example.com", "shop.example.org"] }
}
```

**Node (`@hono/node-server`), Bun or Deno** — use a JSON array string:

```sh
export POPPY_HOSTS='["shop.example.com","shop.example.org"]'
```

`POPPY_ENABLED=false` or invalid overrides return **404** on managed routes, not a fallback page. Use `true` to enable. Deno needs `--allow-env=POPPY_ENABLED,POPPY_HOSTS`.

### Routing and caches

Use GET or HEAD without a query. Managed responses set `Cache-Control: no-store`; exclude both paths from CDN overrides and prerendering. With [Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/binding/), set `"run_worker_first": ["/.well-known/*"]` in Wrangler’s `assets` block. Forward other well-known files to your assets binding.

## APIs and OAuth

Replace the quick-start registration with your existing interfaces:

```ts
app.use(poppy({
  organization: { name: "Example", domain: "example.com" },
  apis: [{ type: "openapi", url: "https://api.example.com/schema", description: "Catalog" }],
  web: { browser_session_endpoint: "https://example.com/join" },
  oauth: {
    issuer: "https://auth.example.com",
    scopes_supported: ["orders:read", "poppy:browser-sign-in"],
    scopes: {
      "orders:read": "View your orders",
      "poppy:browser-sign-in": "Use the website with the access you approve",
    },
    scope_hints: { "orders:read": { changes: "none", personal_data: true } },
  },
}));
```

- APIs must support `Poppy-Session`. To request API-only access, set `web: { disabled: true }`, omit browser join and provide at least one API.
- Agents append `/authorize` to the browser join URL. Omit the query and trailing slash. Set `web.unscoped: true` if sign-in gives full account access and say so in the scope description.
- [RFC 9728](https://www.rfc-editor.org/rfc/rfc9728) metadata names the issuer in `authorization_servers`. Your issuer must list every allowed HTTPS origin in `protected_resources`, without trailing slashes.
- `scopes_supported` lists tokens in managed metadata. Omit it with `manageOAuthRoute: false` or `oauth.disabled: true` (issuer identity without sign-in).
- `scopes` and `scope_hints` appear in `poppy.json` under `auth`. Describe scopes missing from OpenAPI. Each hint needs `personal_data` and `changes` (`none`, `reversible` or `irreversible`).

## Troubleshooting

- **404:** Check `Host`, port, `POPPY_ENABLED` and every entry in `POPPY_HOSTS`. Unlisted preview and `www` hosts are denied. OAuth-only 404 is expected without an issuer.
- **HTML or a redirect:** Move `poppy()` ahead of rewrites, login, static assets, locale routing and fallbacks. Check the edge configuration too.
- **429:** Check WAF, proxy and app rate limits on both paths. A 429 isn't a valid signal that there's no issuer.

[MIT License](LICENSE)
