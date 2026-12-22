import { Hono } from "hono";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { poppy, type PoppyOptions } from "../../src/index.js";

export const organization = { name: "Example", domain: "example.test" };
export const issuer = "https://auth.example.test/company";
export const oauth = { issuer, scopes_supported: ["orders:read"] };

export function createApp(options: Partial<PoppyOptions> = {}) {
  const app = new Hono();
  app.use(secureHeaders());
  app.use(cors());
  app.use(poppy({ organization, ...options }));
  app.use(async (c, next) => {
    c.header("Cache-Control", "public, max-age=600");
    await next();
  });
  app.get("/.well-known/oauth-protected-resource", (c) => c.json({ resource_name: "App" }));
  app.get("/robots.txt", (c) => c.text("User-agent: *"));
  app.get("/sitemap.xml", (c) => c.body("<urlset/>"));
  app.get("/private/*", (c) => c.text("Login required", 401));
  app.get("/", (c) => c.redirect("/en"));
  app.all("*", (c) => c.html("<main>SPA</main>"));
  return app;
}
