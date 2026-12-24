# hono-poppy

Hono 4 and 5 middleware for [Personal Agent Protocol (Poppy 1.0)](https://personalagentprotocol.org/docs/1.0/spec) discovery on Cloudflare Workers, Node.js, Bun, and Deno. Serves `/.well-known/poppy.json` and, when OAuth is configured, [RFC 9728](https://www.rfc-editor.org/rfc/rfc9728) protected-resource metadata at `/.well-known/oauth-protected-resource`.

Serving a static `poppy.json` from an asset bucket falls down on `*.workers.dev` and `*.pages.dev` preview URLs (which end up claiming to be your production domain) and behind SPA fallbacks that answer `/.well-known/oauth-protected-resource` with `200 text/html` instead of a JSON `404`. `hono-poppy` validates `Host` per request, answers unlisted hosts or unconfigured OAuth with a JSON `404`, and sets `Cache-Control: no-store` on both routes.

## Install

```sh
npm install hono-poppy
```

## Usage

Mount `poppy()` on your root `Hono` app after global CORS or security headers, and ahead of auth gates, redirects, `etag()`, or SPA fallbacks:

```ts
// src/index.ts
import { Hono } from "hono";
import { poppy } from "hono-poppy";

const app = new Hono();

app.use(
  poppy({
    organization: { name: "Example", domain: "example.com" },
  }),
);

export default app;
```

Pass `manageOAuthRoute: false` if your app already serves `/.well-known/oauth-protected-resource`. Both routes handle exact `GET` and `HEAD` requests without query strings; unlisted `Host` headers, query strings, or other HTTP methods return a JSON `404` (`{"statusCode":404}`) rather than falling through to `next()`.

### Testing locally

`hono-poppy` requires dotted DNS hostnames (`localhost` and general IP literals are rejected), with one local-development exception: `127.0.0.1:<port>` carrying an explicit non-default port (such as `127.0.0.1:8787`, not `:443`) is allowed in `organization.domain`, `hosts`, or `POPPY_HOSTS`.

Against a local server configured for `example.com`, pass the `Host` header to `curl`:

```sh
curl -H 'Host: example.com' http://127.0.0.1:8787/.well-known/poppy.json
```

```json
{
  "protocol_version": "1.0",
  "organization": { "name": "Example", "domain": "example.com" },
  "web": {}
}
```

`web: {}` advertises ordinary signed-out browsing, and `GET /.well-known/oauth-protected-resource` returns `404` JSON until `oauth` is configured. To open the endpoint directly in a browser locally, run with `POPPY_HOSTS='["127.0.0.1:8787"]'`. On `create-hono`'s Vite-based Cloudflare Workers template (`cf dev`), add `server: { allowedHosts: ["example.com"] }` in `vite.config.ts` when testing with a custom `Host` header.

## Advertising APIs and OAuth

Declare any OpenAPI or MCP endpoints that accept Poppy sessions, along with your OAuth authorization server for signed-in agent access:

```ts
// src/index.ts
import { Hono } from "hono";
import { poppy } from "hono-poppy";

const app = new Hono();

app.use(
  poppy({
    organization: {
      name: "Example",
      domain: "example.com",
      logo_uri: "https://example.com/logo.png",
    },
    web: {
      browser_session_endpoint: "https://example.com/join",
    },
    apis: [
      {
        type: "openapi",
        url: "https://api.example.com/openapi.json",
        description: "Catalog and order lookup",
      },
      {
        type: "mcp",
        url: "https://api.example.com/mcp",
        description: "Product search",
      },
    ],
    oauth: {
      issuer: "https://auth.example.com",
      scopes_supported: ["catalog:search", "poppy:browser-sign-in"],
      scopes: {
        "catalog:search": "Search products via MCP",
        "poppy:browser-sign-in": "Use the website with the permissions you approve",
      },
      scope_hints: {
        "catalog:search": { changes: "none", personal_data: false },
      },
    },
  }),
);

export default app;
```

With `oauth` configured, `/.well-known/oauth-protected-resource` returns `resource: "https://<matched-host>"`, `authorization_servers: [oauth.issuer]`, and optional `scopes_supported` (omit `scopes_supported` to let agents read scopes from your OAuth issuer's server metadata). `/.well-known/poppy.json` includes `auth: { issuer, scopes, scope_hints }`.

Setting `oauth.disabled: true` keeps `200` issuer discovery active on both endpoints while adding `auth.disabled: true` in `poppy.json` so agents know sign-in is turned off. `poppy()` throws at startup if scope fields are set while `oauth.disabled` is `true`, or if `scopes_supported` is set while `manageOAuthRoute` is `false`.

### Using with `better-auth-poppy`

If you pair Hono with `better-auth-poppy` for scoped Poppy browser-session joins on Better Auth, let one package own the `/.well-known/` routes. Keep `poppy()` mounted at the Hono root and skip `better-auth-poppy`'s discovery handler (or pass `manageOAuthRoute: false` if another handler serves `/.well-known/oauth-protected-resource`), keeping `web.browser_session_endpoint` and `oauth` consistent across both configs.

## Options

`poppy(options)` validates configuration at registration and throws a `TypeError` on malformed `https://` DNS URLs, wildcards, or unknown keys:

```ts
export interface PoppyOptions {
  organization: {
    name: string;
    domain: string;      // DNS hostname (or 127.0.0.1:<port> for local dev), without scheme or :443
    logo_uri?: string;   // https:// DNS URL
  };
  hosts?: readonly string[];    // replaces [organization.domain]; include organization.domain to keep both
  enabled?: boolean;            // default: true; false returns JSON 404 on managed routes
  manageOAuthRoute?: boolean;   // default: true
  web?: {
    disabled?: boolean;                // API-only; requires at least one apis entry
    unscoped?: boolean;                // browser sign-in grants full account access
    browser_session_endpoint?: string; // https:// DNS base URL without trailing slash, query, or fragment
  };
  apis?: readonly {
    type: "openapi" | "mcp";
    url: string;
    description: string;
  }[];
  oauth?: {
    issuer: string;
    disabled?: boolean;
    scopes_supported?: readonly string[]; // emitted in /.well-known/oauth-protected-resource
    scopes?: Record<string, string>;      // emitted under auth.scopes in /.well-known/poppy.json
    scope_hints?: Record<string, {        // emitted under auth.scope_hints in /.well-known/poppy.json
      changes: "none" | "reversible" | "irreversible";
      personal_data: boolean;
    }>;
  };
}
```

## Multi-host deployments and runtime bindings

When one deployment serves multiple domains, list all of them in `hosts`. Each response sets `organization.domain` and the OAuth `resource` to whichever host matched. Upstream proxies must preserve the original `Host` header (and HTTP/2 `:authority`), since `X-Forwarded-Host` is ignored and `c.req.url`'s authority must match `Host`.

Override `hosts` and `enabled` at runtime with `POPPY_HOSTS` (a Workers array binding or JSON array string) and `POPPY_ENABLED` (boolean `true`/`false` or `"true"`/`"false"`). Worker bindings on `c.env` take precedence over `process.env`, which overrides options passed to `poppy()`. Empty strings or non-JSON host lists fail closed and return `404` JSON on both routes.

```jsonc
// wrangler.jsonc
{
  "vars": {
    "POPPY_HOSTS": ["shop.example.com", "shop.example.org"]
  }
}
```

If your Worker also uses [Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/binding/), add `"run_worker_first": ["/.well-known/poppy.json", "/.well-known/oauth-protected-resource"]` to the `assets` block in `wrangler.jsonc` so asset routing doesn't intercept those paths before Hono runs.

On Node.js, Bun, or Deno (pass `--allow-env=POPPY_ENABLED,POPPY_HOSTS` on Deno):

```sh
export POPPY_HOSTS='["shop.example.com","shop.example.org"]'
export POPPY_ENABLED=false
```

## Links

- [Poppy Company validator](https://github.com/personal-agent-protocol/personal-agent-protocol/tree/main/kit/company/validate)
- [MIT License](LICENSE)
