# hono-poppy

Hono 4 and 5 middleware for [Personal Agent Protocol (Poppy 1.0)](https://personalagentprotocol.org/docs/1.0/spec) discovery across Cloudflare Workers, Node.js, Bun, and Deno. It serves `/.well-known/poppy.json` and, when OAuth is configured, [RFC 9728](https://www.rfc-editor.org/rfc/rfc9728) protected-resource metadata at `/.well-known/oauth-protected-resource`.

Serving a static `poppy.json` from an asset directory breaks in two common places: preview URLs like `*.workers.dev` or `*.pages.dev` end up advertising themselves as `example.com`, and SPA catch-alls return `200 text/html` on `/.well-known/oauth-protected-resource` where agents expect a JSON `404`. `hono-poppy` checks the incoming `Host` header per request, returns a JSON `404` on unlisted preview domains or missing OAuth, and sets `Cache-Control: no-store` on both routes.

## Install

```sh
npm install hono-poppy
```

## Usage

Register `poppy()` on your root `Hono` app. Put it after global CORS or security headers, and ahead of auth middleware, redirects, `etag()`, or SPA fallbacks:

```ts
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

If your app already serves `/.well-known/oauth-protected-resource`, set `manageOAuthRoute: false` so `poppy()` only handles `/.well-known/poppy.json`.

Both routes answer exact `GET` and `HEAD` requests with no query string. Requests to either path with an unlisted `Host` header, a query string, or another HTTP method return a JSON `404` (`{"statusCode": 404}`) instead of calling `next()`, so they never fall through to an HTML catch-all.

### Testing locally

`hono-poppy` requires a dotted DNS domain and returns `404` for `localhost` or raw IP literals like `127.0.0.1`. Start your dev server and pass your configured `Host` header to `curl`:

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

`web: {}` advertises ordinary signed-out web browsing, and `GET /.well-known/oauth-protected-resource` with the same `Host` header returns `404` JSON until you configure `oauth`.

If you use `create-hono`'s Vite-based Cloudflare Workers template (`cf dev`), add `server: { allowedHosts: ["example.com"] }` in `vite.config.ts` so Vite's host check lets the request reach Hono.

## Options

`poppy(options)` validates your configuration at registration and throws a `TypeError` on malformed `https://` URLs, wildcards, or unknown keys:

```ts
export interface PoppyOptions {
  organization: {
    name: string;
    domain: string;      // DNS hostname without scheme or :443, e.g. "example.com" or "shop.example.com:8443"
    logo_uri?: string;   // https:// URL
  };
  hosts?: readonly string[];    // replaces [organization.domain]; include organization.domain to keep both
  enabled?: boolean;            // default: true; false returns JSON 404 on both routes
  manageOAuthRoute?: boolean;   // default: true
  web?: {
    disabled?: boolean;                // API-only; requires at least one apis entry
    unscoped?: boolean;                // browser sign-in grants full account access
    browser_session_endpoint?: string; // https:// base URL without trailing slash, query, or fragment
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

## Advertising APIs and OAuth

Declare any OpenAPI or MCP endpoints your service exposes for Poppy sessions (whether unauthenticated via `Poppy-Session` or paired with OAuth scopes), along with your OAuth authorization server if you support signed-in agent access:

```ts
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
```

With `oauth` configured, the two routes return:

```jsonc
// GET /.well-known/oauth-protected-resource -> 200
{
  "resource": "https://example.com",
  "authorization_servers": ["https://auth.example.com"],
  "scopes_supported": ["catalog:search", "poppy:browser-sign-in"]
}

// GET /.well-known/poppy.json -> 200
{
  "protocol_version": "1.0",
  "organization": {
    "name": "Example",
    "domain": "example.com",
    "logo_uri": "https://example.com/logo.png"
  },
  "web": {
    "browser_session_endpoint": "https://example.com/join"
  },
  // ...apis, plus:
  "auth": {
    "issuer": "https://auth.example.com",
    "scopes": {
      "catalog:search": "Search products via MCP",
      "poppy:browser-sign-in": "Use the website with the permissions you approve"
    },
    "scope_hints": {
      "catalog:search": { "changes": "none", "personal_data": false }
    }
  }
}
```

Omit `scopes_supported` if you want agents to read supported scopes from your OAuth issuer's own server metadata instead.

In Poppy 1.0, `auth.issuer` also anchors a company's canonical identity across domains. Setting `oauth.disabled: true` keeps `200` issuer discovery active on both endpoints while adding `auth.disabled: true` in `poppy.json` so agents know sign-in is turned off. `poppy()` rejects `scopes_supported` at startup when `oauth.disabled` is `true` or `manageOAuthRoute` is `false`; leave scope fields out when sign-in is disabled.

## Multi-host deployments and runtime bindings

When one deployment serves multiple domains, list all of them in `hosts`. Each response sets `organization.domain` and the OAuth `resource` to whichever host matched. Make sure any upstream proxy preserves the original `Host` header (and HTTP/2 `:authority`), as `X-Forwarded-Host` is ignored and `c.req.url`'s authority must agree with `Host`.

You can override `hosts` and `enabled` at runtime via `POPPY_HOSTS` and `POPPY_ENABLED`. Worker bindings on `c.env` take precedence over `process.env`, which takes precedence over options passed to `poppy()`:

- `POPPY_HOSTS` replaces `hosts` and takes either a native string array binding on Workers or a JSON array string like `'["shop.example.com","shop.example.org"]'`.
- `POPPY_ENABLED` overrides `enabled` and takes boolean `true`/`false` or the strings `"true"`/`"false"`.

Malformed overrides such as an empty string `""` or a comma-separated host string instead of JSON fail closed and return `404` JSON on both routes.

**Wrangler (`wrangler.jsonc`):**

```jsonc
{
  "vars": {
    "POPPY_HOSTS": ["shop.example.com", "shop.example.org"]
  }
}
```

**Cloudflare CLI (`cloudflare.config.ts`):**

```ts
// inside worker.env, using bindings from "cf/config"
POPPY_HOSTS: bindings.json(["shop.example.com", "shop.example.org"]),
```

**Node.js, Bun, or Deno:**

```sh
export POPPY_HOSTS='["shop.example.com","shop.example.org"]'

# or disable discovery on a staging deployment:
export POPPY_ENABLED=false
```

On Deno, grant `--allow-env=POPPY_ENABLED,POPPY_HOSTS` so the middleware can read those variables.

### Cloudflare Workers Static Assets

If your Worker uses [Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/binding/), add `"run_worker_first": ["/.well-known/poppy.json", "/.well-known/oauth-protected-resource"]` to Wrangler's `assets` block so static asset routing doesn't intercept those two paths before Hono runs.

## Links

- [Poppy Company validator](https://github.com/personal-agent-protocol/personal-agent-protocol/tree/main/kit/company/validate)
- [MIT License](LICENSE)
