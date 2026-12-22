import type { MiddlewareHandler } from "hono";
import { parseHosts, parseOptions, servingHost, type PoppyOptions } from "./options.js";

export type { PoppyOptions };

type Overrides = { POPPY_ENABLED?: unknown; POPPY_HOSTS?: unknown };
declare const process: { env?: Overrides } | undefined;

const headers = {
  "Cache-Control": "no-store",
  "Content-Type": "application/json; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
};

function allowed(
  domain: string,
  env: Overrides | undefined,
  config: ReturnType<typeof parseOptions>,
) {
  try {
    const fallback = typeof process === "undefined" ? undefined : process.env;
    const {
      POPPY_ENABLED: enabled = fallback?.POPPY_ENABLED,
      POPPY_HOSTS: hosts = fallback?.POPPY_HOSTS,
    } = env ?? {};
    if (enabled === undefined ? !config.enabled : enabled !== true && enabled !== "true")
      return false;
    if (hosts === undefined) return config.hosts.includes(domain);
    return parseHosts(typeof hosts === "string" ? JSON.parse(hosts) : hosts).includes(domain);
  } catch {
    return false;
  }
}

/**
 * Register at the origin root, before authentication, caching and SPA fallbacks.
 * @example app.use(poppy({ organization: { name: "Example", domain: "example.com" } }))
 * @throws TypeError for invalid discovery options.
 */
export function poppy(options: PoppyOptions): MiddlewareHandler {
  const config = parseOptions(options);
  const { name, logo_uri, web, apis, auth, scopes_supported, manageOAuthRoute } = config;
  return async (c, next) => {
    const { path, method } = c.req;
    const metadata = manageOAuthRoute && path === "/.well-known/oauth-protected-resource";
    if (!metadata && path !== "/.well-known/poppy.json") return next();

    const target = /^https?:\/\/([^/]+)(\/.*)$/.exec(c.req.url);
    const domain = servingHost(target?.[1]);
    const host = c.req.header("host");
    const incoming = c.env?.incoming;
    const authority = incoming?.httpVersionMajor === 2 ? incoming.authority : undefined;
    if (
      (method !== "GET" && method !== "HEAD") ||
      !domain ||
      target?.[2] !== path ||
      (host !== undefined && servingHost(host) !== domain) ||
      (authority !== undefined && servingHost(authority) !== domain) ||
      (metadata && !auth) ||
      !allowed(domain, c.env, config)
    ) {
      return c.json({ statusCode: 404 }, 404, headers);
    }
    if (metadata && auth) {
      return c.json(
        {
          resource: `https://${domain}`,
          authorization_servers: [auth.issuer],
          scopes_supported,
        },
        200,
        headers,
      );
    }
    return c.json(
      { protocol_version: "1.0", organization: { name, domain, logo_uri }, web, apis, auth },
      200,
      headers,
    );
  };
}
