import { expect, it } from "vitest";
import { poppy, type PoppyOptions } from "../src/index.js";
import { createApp, issuer, organization } from "./fixtures/app.js";

const endpoint = "https://example.test/join";
const api = {
  type: "openapi",
  url: "https://example.test/schema",
  description: "Catalog",
} as const;

it("explains how to get started even if disabled", () => {
  expect(() => poppy({ enabled: false } as PoppyOptions)).toThrow(
    "organization.name and organization.domain",
  );
});

it.each([
  [{ organization: { name: "Example" } }, "organization.domain"],
  [{ organization: { ...organization, name: " " } }, "organization.name"],
  [{ organization: { ...organization, logo_uri: "http://example.test" } }, "organization.logo_uri"],
  [{ organization: { ...organization, secret: true } }, "organization.secret"],
  [{ protocol_version: "1.1" }, "protocol_version"],
  [{ enabled: "true" }, "enabled"],
  [{ manageOAuthRoute: 1 }, "manageOAuthRoute"],
  [{ hosts: "example.test" }, "hosts"],
  [{ hosts: [] }, "hosts"],
  [{ hosts: new Array(1) }, "hosts"],
  [{ web: null }, "web"],
  [{ web: { disabled: "false" } }, "web.disabled: expected true or false"],
  [{ web: { unscoped: "false" } }, "web.unscoped: expected true or false"],
  [{ web: { disabled: true } }, "web.disabled"],
  [{ web: { disabled: true, browser_session_endpoint: endpoint }, apis: [api] }, "web.disabled"],
  [{ web: { unscoped: true } }, "web.unscoped"],
  [{ web: { browser_session_endpoint: `${endpoint}?query` } }, "web.browser_session_endpoint"],
  [{ web: { browser_session_endpoint: `${endpoint}/` } }, "web.browser_session_endpoint"],
  [{ apis: {} }, "apis"],
  [{ apis: [{ ...api, type: "rest" }] }, "apis.0.type"],
  [{ apis: [{ ...api, url: "https://user@example.test" }] }, "apis.0.url"],
  [{ apis: [{ ...api, description: "" }] }, "apis.0.description"],
  [{ oauth: {} }, "oauth.issuer"],
  [{ oauth: { issuer: `${issuer}#fragment` } }, "oauth.issuer"],
  [{ oauth: { issuer: "https://bad..test/" } }, "oauth.issuer"],
  [{ oauth: { issuer, disabled: "false" } }, "oauth.disabled"],
  [{ oauth: { issuer, scopes_supported: ["bad scope"] } }, "oauth.scopes_supported.0"],
  [{ oauth: { issuer, scopes_supported: "read" } }, "oauth.scopes_supported"],
  [{ oauth: { issuer, disabled: true, scopes_supported: ["read"] } }, "oauth.scopes_supported"],
  [
    { manageOAuthRoute: false, oauth: { issuer, scopes_supported: ["read"] } },
    "oauth.scopes_supported",
  ],
  [{ oauth: { issuer, scopes: { read: " " } } }, "oauth.scopes.read"],
  [{ oauth: { issuer, scopes: { "bad scope": "Read" } } }, "oauth.scopes"],
  [{ oauth: { issuer, scope_hints: { read: { changes: "none" } } } }, "read.personal_data"],
  [
    { oauth: { issuer, scope_hints: { read: { changes: "maybe", personal_data: true } } } },
    "read.changes",
  ],
  [{ auth: { issuer } }, "poppy.auth"],
] as const)("rejects invalid configuration %j", (input, field) => {
  expect(() => poppy({ organization, ...input } as PoppyOptions)).toThrow(field);
});

it.each([
  "*.test",
  "https://example.test",
  "bad..test",
  "-bad.test",
  "localhost",
  "127.0.0.1",
  "169.254.169.254",
  "10.0.0.1:8443",
  "999.999.999.999",
  "0x7f.0x1",
  "app.localhost",
  "example.test.",
  "example.test:443",
  "example.test:8443:443",
  "example.test:0",
  "example.test:65536",
])("rejects configured host %s", (host) => {
  expect(() => poppy({ organization, hosts: [host] })).toThrow("hosts");
});

it.each([
  "example.test:443/logo",
  "example.test/logo#id",
  "example.test/a/../b",
  "example.test/%2E./b",
  "example.test/é",
  "127.0.0.1/logo",
])("rejects noncanonical HTTPS URL %s", (value) => {
  expect(() => poppy({ organization: { ...organization, logo_uri: `https://${value}` } })).toThrow(
    "organization.logo_uri",
  );
});

it.each([{ disabled: true }, { disabled: false, scopes_supported: [] }])(
  "publishes only validated fields and omits empty RFC 9728 parameters: %j",
  async (options) => {
    const web = { browser_session_endpoint: endpoint, unscoped: true };
    const oauth = { issuer, ...options };
    const company = { ...organization, logo_uri: "https://example.test/logo.png" };
    const app = createApp({ organization: company, web, oauth, apis: [api] });
    const headers = { host: company.domain };
    oauth.issuer = "http://invalid";
    const res = await app.request("https://example.test/.well-known/poppy.json", { headers });
    expect(await res.json()).toEqual({
      organization: company,
      protocol_version: "1.0",
      web,
      apis: [api],
      auth: { issuer, disabled: options.disabled },
    });
    const metadata = await app.request(
      "https://example.test/.well-known/oauth-protected-resource",
      {
        headers,
      },
    );
    expect(await metadata.json()).toEqual({
      resource: "https://example.test",
      authorization_servers: [issuer],
    });
  },
);

it("keeps hints and descriptions in discovery and unique supported tokens in RFC 9728", async () => {
  const scopes = { "poppy:browser-sign-in": "Full website access" };
  const scope_hints = {
    "poppy:browser-sign-in": { changes: "irreversible", personal_data: true },
  } as const;
  const app = createApp({
    web: { browser_session_endpoint: endpoint, unscoped: true },
    oauth: {
      issuer,
      scopes,
      scope_hints,
      scopes_supported: ["poppy:browser-sign-in", "poppy:browser-sign-in"],
    },
  });
  const res = await app.request("https://example.test/.well-known/poppy.json");
  expect(await res.json()).toMatchObject({ auth: { issuer, scopes, scope_hints } });
  const meta = await app.request("https://example.test/.well-known/oauth-protected-resource");
  expect(await meta.json()).toEqual({
    resource: "https://example.test",
    authorization_servers: [issuer],
    scopes_supported: ["poppy:browser-sign-in"],
  });
});

it("permits signed-out API-only discovery", async () => {
  const web = { disabled: true };
  const apis = [{ ...api, type: "mcp" as const }];
  const res = await createApp({ apis, web }).request(
    "https://example.test/.well-known/poppy.json",
    {
      headers: { host: organization.domain },
    },
  );
  expect(await res.json()).toEqual({ protocol_version: "1.0", organization, web, apis });
});
