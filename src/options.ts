import { parseOptions, PoppyConfigError } from "poppy-core";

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

function checkHost(value: string, field: string) {
  // Hono requires DNS hosts, except explicitly ported loopback development servers.
  if (/^(?:https:\/\/)?[\d.]+(?=[:/?]|$)/.test(value) && !/^127\.0\.0\.1:\d+$/.test(value))
    throw new TypeError(`[hono-poppy] ${field}: expected a DNS name`);
}

export function configure(options: PoppyOptions) {
  if (!options?.organization)
    throw new TypeError("[hono-poppy] Set organization.name and organization.domain");
  try {
    const { manageOAuthRoute = true } = options;
    const config = parseOptions({ ...options, manageOAuthRoute }, { rootOnly: true });
    checkHost(options.organization.domain, "organization.domain");
    config.hosts.forEach((host) => checkHost(host, "hosts"));
    if (config.organization.logo_uri)
      checkHost(config.organization.logo_uri, "organization.logo_uri");
    if (config.document.auth) checkHost(config.document.auth.issuer, "oauth.issuer");
    if (config.join) checkHost(config.join.url, "web.browser_session_endpoint");
    config.document.apis?.forEach((api, i) => checkHost(api.url, `apis.${i}.url`));
    return config;
  } catch (error) {
    if (!(error instanceof PoppyConfigError)) throw error;
    const message = error.message
      .replace(/\[(\d+)\]/g, ".$1")
      .replace(/^oauth: scopes_supported/, "oauth.scopes_supported:");
    throw new TypeError(`[hono-poppy] poppy.${message}`);
  }
}
