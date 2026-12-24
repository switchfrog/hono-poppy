import type { MiddlewareHandler } from "hono";
import { createResponder, discoveryPath, metadataPath } from "poppy-core";
import { configure, type PoppyOptions } from "./options.js";

export type { PoppyOptions };

type Overrides = { POPPY_ENABLED?: unknown; POPPY_HOSTS?: unknown };
declare const process: { env?: Overrides } | undefined;

/** Register at the origin root, before authentication, caching and SPA fallbacks. */
export function poppy(options: PoppyOptions): MiddlewareHandler {
  const config = configure(options);
  const organization = { ...options.organization };
  const defaults = createResponder({ ...config, enabled: true });

  function deployment(env?: Overrides) {
    const fallback = typeof process === "undefined" ? undefined : process.env;
    const {
      POPPY_ENABLED: enabled = fallback?.POPPY_ENABLED,
      POPPY_HOSTS: hosts = fallback?.POPPY_HOSTS,
    } = env ?? {};
    if (enabled === undefined ? !config.enabled : enabled !== true && enabled !== "true") return;
    if (hosts === undefined) return defaults;
    try {
      const list = typeof hosts === "string" ? JSON.parse(hosts) : hosts;
      if (!Array.isArray(list)) return;
      const { resources } = configure({ organization, hosts: list });
      return createResponder({ ...config, resources, enabled: true });
    } catch {
      return;
    }
  }

  return async (c, next) => {
    const { path, method } = c.req;
    if (path !== discoveryPath && !(config.manageOAuthRoute && path === metadataPath))
      return next();
    // Hono may decode the pathname; only serve the exact raw request target.
    const target = /^https?:\/\/([^/]+)(\/.*)$/.exec(c.req.url);
    const host = c.req.header("host");
    const incoming = c.env?.incoming;
    const authority = incoming?.httpVersionMajor === 2 ? incoming.authority : undefined;
    const result = deployment(c.env)?.respond({
      path,
      method,
      host: target?.[2] === path ? target[1] : undefined,
      authority: host ?? authority,
    });
    if (
      result?.status !== 200 ||
      (host !== undefined &&
        authority !== undefined &&
        host.toLowerCase().replace(/^([^:]+):443$/, "$1") !==
          authority.toLowerCase().replace(/^([^:]+):443$/, "$1"))
    ) {
      return c.json({ statusCode: 404 }, 404, {
        "Cache-Control": "no-store",
        "Content-Type": "application/json; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
      });
    }
    return new Response(result.body, result);
  };
}
