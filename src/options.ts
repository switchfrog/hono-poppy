interface Api {
  /** The protocol the endpoint implements. */
  type: "openapi" | "mcp";
  /** Absolute HTTPS URL of the schema or MCP server. */
  url: string;
  /** What the Personal Agent can do here. */
  description: string;
}

interface ScopeHint {
  /** Most consequential action allowed by this scope. */
  changes: "none" | "reversible" | "irreversible";
  /** Whether any action shows or changes personal data. */
  personal_data: boolean;
}

interface OAuth {
  /** Exact HTTPS issuer identifier, without query or fragment. */
  issuer: string;
  /** Keep issuer identity but offer no agent sign-in. */
  disabled?: boolean | undefined;
  /** Scope tokens in managed RFC 9728 metadata. */
  scopes_supported?: readonly string[] | undefined;
  /** Descriptions for scopes not already described by OpenAPI. */
  scopes?: Record<string, string> | undefined;
  /** Optional consequences for each scope, published alongside descriptions. */
  scope_hints?: Record<string, ScopeHint> | undefined;
}

/** Public Poppy 1.0 declarations. Never put credentials in these options. */
export interface PoppyOptions {
  /** Company identity. */
  organization: {
    /** Public display name. */
    name: string;
    /** Exact DNS name without scheme, path or :443. */
    domain: string;
    /** Absolute HTTPS logo URL. */
    logo_uri?: string | undefined;
  };
  /** Serve discovery. Defaults to true; POPPY_ENABLED overrides it. */
  enabled?: boolean | undefined;
  /** Exact hosts, replacing the organization domain. POPPY_HOSTS overrides this list. */
  hosts?: readonly string[] | undefined;
  /** Set false to leave protected resource metadata entirely to the application. */
  manageOAuthRoute?: boolean | undefined;
  /** Defaults to signed-out browsing. */
  web?:
    | {
        /** Request API-only access; requires at least one API and no browser join. */
        disabled?: boolean | undefined;
        /** Browser sign-in grants full account access. Requires browser join. */
        unscoped?: boolean | undefined;
        /** HTTPS base URL of your existing browser join flow. */
        browser_session_endpoint?: string | undefined;
      }
    | undefined;
  /** Existing Session-aware APIs, each with an HTTPS URL and short description. */
  apis?: readonly Api[] | undefined;
  /** Existing issuer. Without one the managed RFC 9728 route returns 404. */
  oauth?: OAuth | undefined;
}

function invalid(field: string, message: string): never {
  throw new TypeError(`[hono-poppy] ${field}: ${message}`);
}

function fields(value: object, path: string, keys?: string[]) {
  if (Object.prototype.toString.call(value) !== "[object Object]")
    invalid(path, "expected an object");
  if (keys)
    for (const key of Object.keys(value)) {
      if (!keys.includes(key)) invalid(`${path}.${key}`, `expected one of ${keys.join(", ")}`);
    }
}

function flag(value: boolean | undefined, path: string) {
  if (value !== undefined && typeof value !== "boolean") invalid(path, "expected true or false");
  return value;
}

function text(value: string, path: string) {
  if (typeof value !== "string" || !value.trim()) invalid(path, "expected non-empty text");
  return value.trim();
}

function isHost(value: unknown): value is string {
  if (typeof value !== "string" || !/^[a-z0-9.-]+(?::[1-9]\d{0,4})?$/i.test(value)) return false;
  const [name, port] = value.split(":");
  return (
    name.length <= 253 &&
    name.includes(".") &&
    !/\.(?:\d+|0x[a-f0-9]*|localhost)$/i.test(name) &&
    name.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)) &&
    (!port || (port !== "443" && Number(port) <= 65535))
  );
}

/** @internal */
export function servingHost(value: string | undefined) {
  const host = value?.replace(/^([^:]+):443$/, "$1");
  return isHost(host) ? host.toLowerCase() : undefined;
}

function list(value: unknown, path: string): asserts value is readonly unknown[] {
  if (!Array.isArray(value) || value.includes(undefined))
    invalid(path, "expected an array without missing items");
}

/** @internal */
export function parseHosts(value: unknown) {
  list(value, "hosts");
  if (!value.length) invalid("hosts", "list at least one host or set enabled: false");
  return value.map((host, i) => {
    if (!isHost(host))
      invalid(`hosts.${i}`, "use a DNS name like example.com or shop.example.com:8443");
    return host.toLowerCase();
  });
}

function https(value: string, path: string, base = false) {
  if (typeof value !== "string" || !value.startsWith("https://"))
    invalid(path, "use an absolute https:// URL");
  if (!isHost(value.slice(8).split(/[/?#]/, 1)[0]))
    invalid(path, "use a DNS host without credentials or :443");
  if (/[^!-~]|[\\#]|%(?![a-f0-9]{2})/i.test(value) || !URL.canParse(value))
    invalid(path, "remove fragments and percent-encode invalid URL characters");
  if (/\/(?:\.|%2e){1,2}(?:\/|$)/i.test(value.split("?", 1)[0]))
    invalid(path, "remove dot segments");
  if (base && value.includes("?")) invalid(path, "remove the query");
  return value;
}

function scopeToken(token: string, path: string) {
  if (typeof token !== "string" || !/^[\x21\x23-\x5b\x5d-\x7e]+$/.test(token))
    invalid(path, "expected an OAuth scope token");
  return token;
}

function scopeMap<T>(
  values: Record<string, T> | undefined,
  path: string,
  parse: (value: T, field: string) => T,
) {
  if (values === undefined) return;
  fields(values, path);
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => [
      scopeToken(key, path),
      parse(value, `${path}.${key}`),
    ]),
  );
}

function parseOAuth(oauth: OAuth, managed: boolean) {
  fields(oauth, "oauth", ["issuer", "disabled", "scopes_supported", "scopes", "scope_hints"]);
  const disabled = flag(oauth.disabled, "oauth.disabled");
  const supported = oauth.scopes_supported;
  if (supported !== undefined) {
    list(supported, "oauth.scopes_supported");
    if (!managed || disabled)
      invalid("oauth.scopes_supported", "requires managed OAuth metadata and enabled sign-in");
  }
  const scopes = supported?.map((token, i) => scopeToken(token, `oauth.scopes_supported.${i}`));
  return {
    scopes_supported: scopes?.length ? [...new Set(scopes)] : undefined,
    auth: {
      issuer: https(oauth.issuer, "oauth.issuer", true),
      disabled,
      scopes: scopeMap(oauth.scopes, "oauth.scopes", text),
      scope_hints: scopeMap(oauth.scope_hints, "oauth.scope_hints", (hint, path) => {
        fields(hint, path, ["changes", "personal_data"]);
        const { changes, personal_data } = hint;
        if (!["none", "reversible", "irreversible"].includes(changes))
          invalid(`${path}.changes`, "expected none, reversible or irreversible");
        if (typeof personal_data !== "boolean")
          invalid(`${path}.personal_data`, "expected true or false");
        return { changes, personal_data };
      }),
    },
  };
}

/** @internal */
export function parseOptions(options: PoppyOptions) {
  if (!options?.organization) invalid("poppy", "set organization.name and organization.domain");
  fields(options, "poppy", [
    "organization",
    "enabled",
    "hosts",
    "manageOAuthRoute",
    "web",
    "apis",
    "oauth",
  ]);
  const { organization, web = {}, oauth, apis, hosts = [organization.domain] } = options;
  const manageOAuthRoute = flag(options.manageOAuthRoute, "manageOAuthRoute") ?? true;
  fields(organization, "organization", ["name", "domain", "logo_uri"]);
  if (!isHost(organization.domain))
    invalid(
      "organization.domain",
      "use a DNS name without a scheme, path or :443, e.g. example.com",
    );
  const name = text(organization.name, "organization.name");
  const logo_uri =
    organization.logo_uri === undefined
      ? undefined
      : https(organization.logo_uri, "organization.logo_uri");
  fields(web, "web", ["disabled", "unscoped", "browser_session_endpoint"]);
  const disabled = flag(web.disabled, "web.disabled");
  const unscoped = flag(web.unscoped, "web.unscoped");
  const endpoint = web.browser_session_endpoint;
  if (endpoint !== undefined && https(endpoint, "web.browser_session_endpoint", true).endsWith("/"))
    invalid("web.browser_session_endpoint", "remove the trailing slash");
  if (disabled && (endpoint || !apis?.length))
    invalid("web.disabled", "list an API and remove browser_session_endpoint");
  if (unscoped && !endpoint) invalid("web.unscoped", "set web.browser_session_endpoint");
  if (apis !== undefined) list(apis, "apis");
  const interfaces = apis?.map((api, i) => {
    const path = `apis.${i}`;
    fields(api, path, ["type", "url", "description"]);
    if (api.type !== "openapi" && api.type !== "mcp")
      invalid(`${path}.type`, "expected openapi or mcp");
    return {
      type: api.type,
      url: https(api.url, `${path}.url`),
      description: text(api.description, `${path}.description`),
    };
  });
  return {
    enabled: flag(options.enabled, "enabled") ?? true,
    manageOAuthRoute,
    hosts: parseHosts(hosts),
    name,
    logo_uri,
    ...(oauth === undefined ? {} : parseOAuth(oauth, manageOAuthRoute)),
    web: { disabled, unscoped, browser_session_endpoint: endpoint },
    apis: interfaces?.length ? interfaces : undefined,
  };
}
