import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { get } from "node:http";
import { connect, createServer } from "node:http2";
import type { Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp, issuer, oauth, organization } from "./fixtures/app.js";

const discovery = "/.well-known/poppy.json";
const metadata = "/.well-known/oauth-protected-resource";
const paths = [discovery, metadata];
const hosts = ["example.test", "example.test:8443"];
const headers = { accept: "text/html", "x-forwarded-host": "example.test" };

async function expectNotFound(res: Response) {
  expect(res.status).toBe(404);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
  expect(await res.json()).toEqual({ statusCode: 404 });
}

function client(port: number) {
  return async (path: string, host = "example.test", method = "GET") => {
    const req = get({ hostname: "127.0.0.1", port, path, method, headers: { ...headers, host } });
    const [res] = await once(req, "response");
    return new Response(await text(res), { status: res.statusCode, headers: res.headers });
  };
}

async function listeningPort(server: Server) {
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing Node port");
  return address.port;
}

async function nodeServer(withIssuer: boolean) {
  const app = createApp({ hosts, oauth: withIssuer ? oauth : undefined });
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  return {
    request: client(await listeningPort(server)),
    close: () => server.close(),
  };
}

async function worker(withIssuer: boolean) {
  const bundle = await build({
    stdin: {
      contents: `import { createApp, oauth } from "./fixtures/app.ts";
        export default createApp(${withIssuer ? "{ oauth }" : ""});`,
      resolveDir: fileURLToPath(new URL(".", import.meta.url)),
    },
    bundle: true,
    format: "esm",
    write: false,
  });
  const directory = await mkdtemp(join(tmpdir(), "hono-poppy-"));
  await mkdir(join(directory, ".well-known"));
  for (const path of paths) await writeFile(join(directory, path), "stale asset");
  const mf = new Miniflare({
    telemetry: { enabled: false },
    cf: false,
    logRequests: false,
    workers: [
      {
        config: {
          name: "poppy",
          compatibilityDate: "2026-12-21",
          manifest: {
            mainModule: "worker.js",
            modules: { "worker.js": { type: "esm", contents: bundle.outputFiles[0].text } },
          },
          env: {
            POPPY_ENABLED: { type: "text", value: "true" },
            POPPY_HOSTS: { type: "text", value: JSON.stringify(hosts) },
          },
          assets: { directory, hasUserWorker: true, runWorkerFirst: ["/.well-known/*"] },
        },
      },
    ],
  });
  return {
    request: client(Number((await mf.ready).port)),
    async close() {
      await mf.dispose();
      await rm(directory, { recursive: true });
    },
  };
}

describe.each([
  ["Node", nodeServer],
  ["workerd", worker],
] as const)("%s", (_, start) => {
  let guest: Awaited<ReturnType<typeof start>>;
  let signed: typeof guest;
  beforeAll(async () => {
    guest = await start(false);
    signed = await start(true);
  });
  afterAll(async () => {
    await guest?.close();
    await signed?.close();
  });

  it.each(["example.test", "EXAMPLE.TEST", "example.test:443", "example.test:8443"])(
    "binds both documents to %s",
    async (host) => {
      const domain = host.toLowerCase().replace(/:443$/, "");
      for (const path of paths) {
        const res = await signed.request(path, host);
        expect(res.status).toBe(200);
        expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
        expect(res.headers.get("cache-control")).toBe("no-store");
        expect(res.headers.get("access-control-allow-origin")).toBe("*");
        expect(res.headers.get("x-frame-options")).toBe("SAMEORIGIN");
        expect(res.headers.get("x-content-type-options")).toBe("nosniff");
        expect(await res.json()).toEqual(
          path === metadata
            ? {
                resource: `https://${domain}`,
                authorization_servers: [issuer],
                scopes_supported: ["orders:read"],
              }
            : {
                protocol_version: "1.0",
                organization: { ...organization, domain },
                web: {},
                auth: { issuer },
              },
        );
        const head = await signed.request(path, host, "HEAD");
        expect(head.status).toBe(200);
        expect(head.headers.get("content-type")).toBe(res.headers.get("content-type"));
        expect(await head.text()).toBe("");
      }
    },
  );

  it.each(["preview.workers.dev", "example.test.", "example.test:8444", "bad..test", ""])(
    "ignores forwarded host on %s",
    async (host) => {
      for (const path of paths) {
        await expectNotFound(await signed.request(path, host));
        expect((await signed.request(path, host, "HEAD")).status).toBe(404);
      }
    },
  );

  it("never serves discovery or SPA content on POST", async () => {
    for (const path of paths)
      await expectNotFound(await signed.request(path, "example.test", "POST"));
  });

  it("does not serve declarations at noncanonical discovery URLs", async () => {
    for (const path of [discovery + "?preview=1", "/.well-known/%70oppy.json"]) {
      expect((await guest.request(path)).status).toBe(404);
    }
  });

  it("answers before the auth, locale, caching and SPA handlers without claiming unrelated paths", async () => {
    expect(await (await guest.request(discovery)).json()).toEqual({
      protocol_version: "1.0",
      organization,
      web: {},
    });
    await expectNotFound(await guest.request(metadata));
    expect((await guest.request("/")).headers.get("location")).toBe("/en");
    expect((await guest.request("/private/orders")).status).toBe(401);
    expect(await (await guest.request("/robots.txt")).text()).toBe("User-agent: *");
    expect(await (await guest.request("/sitemap.xml")).text()).toBe("<urlset/>");
    const spa = await guest.request("/en");
    expect(spa.headers.get("cache-control")).toBe("public, max-age=600");
    expect(await spa.text()).toBe("<main>SPA</main>");
  });
});

it.for([
  ["preview.example.test", "example.test"],
  ["example.test:8443", "example.test:8443:443"],
])(
  "rejects absolute target %s with conflicting Host %s",
  async ([target, host], { onTestFinished }) => {
    const server = await nodeServer(true);
    onTestFinished(() => {
      server.close();
    });
    for (const path of paths)
      await expectNotFound(await server.request(`https://${target}${path}`, host));
  },
);

it("uses Node HTTP/2 :authority and rejects a conflicting Host", async () => {
  const server = serve({
    createServer,
    fetch: createApp({ oauth }).fetch,
    hostname: "127.0.0.1",
    port: 0,
  });
  const session = connect(`http://127.0.0.1:${await listeningPort(server)}`);
  try {
    for (const path of paths) {
      for (const host of [undefined, "preview.example.test"]) {
        const req = session.request({ ":path": path, ":authority": "example.test", host });
        const [response] = await once(req, "response");
        expect(response[":status"]).toBe(host ? 404 : 200);
        expect(response["cache-control"]).toBe("no-store");
        await text(req);
      }
    }
  } finally {
    session.destroy();
    server.close();
  }
});

it("uses the URL authority for app.request without a Host header", async () => {
  const app = createApp({ oauth });
  for (const path of paths)
    expect((await app.request(`https://example.test${path}`)).status).toBe(200);
});

it.each([
  "www.example.test",
  "staging.example.test",
  "preview.vercel.app",
  "preview.pages.dev",
  "preview.netlify.app",
])("rejects unlisted URL %s without trusting forwarded host", async (host) => {
  const app = createApp({ oauth });
  for (const path of paths) {
    await expectNotFound(await app.request(`https://${host}${path}`, { headers }));
    expect((await app.request(`https://${host}${path}`, { headers, method: "HEAD" })).status).toBe(
      404,
    );
  }
});

it.each([
  "",
  "bad..test",
  "example.test,evil.test",
  "example.test:8443:443",
  "example.test:443:443",
])("rejects invalid Host %s even behind a trusted URL", async (host) => {
  const app = createApp({ hosts, oauth });
  for (const path of paths) {
    await expectNotFound(
      await app.request(`https://example.test${path}`, {
        headers: { ...headers, host },
      }),
    );
  }
});

it("reads process overrides at request time; bindings win and invalid input fails closed", async () => {
  const app = createApp({ oauth });
  const request = (path: string, env = {}) =>
    app.request(`https://shop.test${path}`, { headers: { host: "shop.test" } }, env);
  try {
    vi.stubEnv("POPPY_HOSTS", '["SHOP.test"]');
    vi.stubEnv("POPPY_ENABLED", "true");
    for (const path of paths) {
      expect((await request(path)).status).toBe(200);
      for (const POPPY_HOSTS of ["shop.test", "null", "", [], ["shop.test", "*"], null]) {
        expect((await request(path, { POPPY_HOSTS })).status).toBe(404);
      }
      for (const POPPY_ENABLED of [false, "false", 1, "", "on", null]) {
        expect((await request(path, { POPPY_ENABLED })).status).toBe(404);
      }
    }
    vi.stubEnv("POPPY_ENABLED", "false");
    expect((await request(discovery)).status).toBe(404);
    expect((await request(discovery, { POPPY_ENABLED: true })).status).toBe(200);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("leaves app-owned metadata and caching alone even when disabled", async () => {
  const app = createApp({ manageOAuthRoute: false, enabled: false });
  const res = await app.request(metadata);
  expect(res.headers.get("cache-control")).toBe("public, max-age=600");
  expect(await res.json()).toEqual({ resource_name: "App" });
});
