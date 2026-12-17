import { BrowserAuthError, BrowserAuthErrorCodes, InteractionRequiredAuthError } from "@azure/msal-browser";
import { AuthType } from "AuthType";
import { configContext, Platform } from "ConfigContext";
import { t } from "Localization/t";
import { userContext } from "UserContext";
import { getMsalInstance } from "Utils/MsalUtils";

export type FabricEnvironment = "prod" | "msit";

// MSIT is Microsoft's internal Fabric ring; it accepts the same token audiences as production.
const fabricEndpoints: Record<FabricEnvironment, { api: string; oneLake: string }> = {
  prod: {
    api: "https://api.fabric.microsoft.com/v1",
    oneLake: "https://onelake.table.fabric.microsoft.com/delta",
  },
  msit: {
    api: "https://msitapi.fabric.microsoft.com/v1",
    oneLake: "https://msit-onelake.table.fabric.microsoft.com/delta",
  },
};

// Links into the Fabric UI always use the public host, whichever API ring is selected.
const fabricPortal = "https://app.fabric.microsoft.com";
const itemPaths: Partial<Record<string, string>> = { lakehouse: "lakehouses", warehouse: "datawarehouses" };

const getFabricPortalUrl = (...segments: string[]): string => {
  const url = new URL(`/${segments.map(encodeURIComponent).join("/")}`, fabricPortal);
  url.searchParams.set("experience", "fabric-developer");
  return url.href;
};

export const fabricLinks = {
  workspace: (workspaceId: string): string => getFabricPortalUrl("groups", workspaceId),
  // Accepts item types ("Lakehouse", "Warehouse") and copy job source types ("LakehouseTable", "DataWarehouseTable").
  item: (workspaceId: string, itemId: string, type?: string): string => {
    const kind = type
      ?.toLowerCase()
      .replace(/table$/, "")
      .replace(/^data/, "");
    const path = kind && itemPaths[kind];
    return path ? getFabricPortalUrl("groups", workspaceId, path, itemId) : fabricLinks.workspace(workspaceId);
  },
  copyJob: (workspaceId: string, copyJobId: string): string =>
    getFabricPortalUrl("groups", workspaceId, "copyjobs", copyJobId),
  connections: (): string => getFabricPortalUrl("groups", "me", "gateways"),
};

// Development builds start on MSIT, where the test workspaces live; production builds always use production.
let selectedEnvironment: FabricEnvironment = "msit";

export type TokenResource = "fabric" | "storage";

// Phase 1 delegated scopes from docs/reverse-etl-fabric-fpa-plan.md (no schedules).
const resources: Record<TokenResource, { audience: string; scopes: string[] }> = {
  fabric: {
    audience: "https://api.fabric.microsoft.com",
    scopes: [
      "Workspace.Read.All",
      // Only Provision Identity (Create workspace identity) needs this broad scope.
      "Workspace.ReadWrite.All",
      "Lakehouse.Read.All",
      "Warehouse.Read.All",
      "Connection.ReadWrite.All",
      "CopyJob.ReadWrite.All",
      "CopyJob.Execute.All",
    ].map((scope) => `https://api.fabric.microsoft.com/${scope}`),
  },
  // OneLake table metadata (column types) only accepts Azure Storage tokens.
  storage: { audience: "https://storage.azure.com", scopes: ["https://storage.azure.com/user_impersonation"] },
};

// Development-only stand-in for MSAL while first-party preauthorization is pending.
// Held in memory only: never persisted, logged or sent anywhere except the token's own API.
const testTokens = new Map<TokenResource, { token: string; expiresAt: Date }>();

export const isTestTokenAllowed = (): boolean => process.env.NODE_ENV === "development";

const decodeClaims = (token: string): Record<string, unknown> | undefined => {
  const payload = token.split(".")[1];
  if (!payload) {
    return undefined;
  }
  try {
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const claims: unknown = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")));
    return typeof claims === "object" && claims !== null ? (claims as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};

export const setTestToken = (resource: TokenResource, token: string): Date => {
  if (!isTestTokenAllowed()) {
    throw new Error(t("reverseEtl.testTokenNotAllowed"));
  }
  const trimmed = token.trim().replace(/^Bearer\s+/i, "");
  const claims = decodeClaims(trimmed);
  if (!claims || typeof claims.exp !== "number") {
    throw new Error(t("reverseEtl.testTokenInvalid"));
  }
  const expected = resources[resource].audience;
  if (typeof claims.aud !== "string" || claims.aud.replace(/\/+$/, "") !== expected) {
    throw new Error(t("reverseEtl.testTokenWrongAudience", { audience: String(claims.aud), expected }));
  }
  const expiresAt = new Date(claims.exp * 1000);
  if (expiresAt.getTime() <= Date.now()) {
    throw new Error(t("reverseEtl.testTokenExpired"));
  }
  testTokens.set(resource, { token: trimmed, expiresAt });
  return expiresAt;
};

export const clearTestToken = (resource: TokenResource): void => {
  testTokens.delete(resource);
};

export const getTestTokenExpiry = (resource: TokenResource): Date | undefined =>
  isTestTokenAllowed() ? testTokens.get(resource)?.expiresAt : undefined;

// Only development builds can leave production, like test tokens.
export const getFabricEnvironment = (): FabricEnvironment => (isTestTokenAllowed() ? selectedEnvironment : "prod");

export const setFabricEnvironment = (environment: FabricEnvironment): void => {
  if (!isTestTokenAllowed()) {
    throw new Error(t("reverseEtl.testTokenNotAllowed"));
  }
  selectedEnvironment = environment;
};

export const getFabricEndpoints = (): { api: string; oneLake: string } => fabricEndpoints[getFabricEnvironment()];

export type WorkspaceRole = "Admin" | "Member" | "Contributor" | "Viewer";

export interface FabricWorkspace {
  id: string;
  displayName: string;
  type?: string;
}

export class FabricAuthenticationRequiredError extends Error {
  constructor() {
    super(t("reverseEtl.authenticationRequired"));
    this.name = "FabricAuthenticationRequiredError";
  }
}

export const isReverseEtlSupported = (): boolean =>
  userContext.apiType === "SQL" &&
  configContext.AAD_ENDPOINT === "https://login.microsoftonline.com/" &&
  (configContext.platform === Platform.Portal ||
    (configContext.platform === Platform.Hosted && userContext.authType === AuthType.AAD));

export const acquireToken = async (resource: TokenResource, interactive = false): Promise<string> => {
  if (!isReverseEtlSupported()) {
    throw new Error(t("reverseEtl.unsupported"));
  }

  const testToken = isTestTokenAllowed() ? testTokens.get(resource) : undefined;
  if (testToken) {
    if (testToken.expiresAt.getTime() <= Date.now()) {
      testTokens.delete(resource);
      throw new Error(t("reverseEtl.testTokenExpired"));
    }
    return testToken.token;
  }

  const instance = await getMsalInstance();
  const tenantId =
    userContext.tenantId ??
    (configContext.platform === Platform.Hosted ? localStorage.getItem("cachedTenantId") : undefined);
  const loginHint = userContext.userName;
  const accounts = instance.getAllAccounts();
  // Never silently pick an unrelated cached identity in the Portal iframe.
  const account = loginHint
    ? accounts.find((candidate) => candidate.username.toLowerCase() === loginHint.toLowerCase())
    : instance.getActiveAccount() ?? (accounts.length === 1 ? accounts[0] : undefined);

  if (!tenantId || (!account && !loginHint)) {
    throw new Error(t("reverseEtl.sessionUnavailable"));
  }

  const request = {
    scopes: resources[resource].scopes,
    authority: `${configContext.AAD_ENDPOINT}${tenantId}`,
    account,
    loginHint: loginHint ?? account?.username,
  };

  try {
    const result = interactive
      ? await instance.acquireTokenPopup(request)
      : account
      ? await instance.acquireTokenSilent({ ...request, account })
      : await instance.ssoSilent(request);

    if (
      result.tenantId !== tenantId ||
      !result.account ||
      (account && result.account.homeAccountId !== account.homeAccountId) ||
      (loginHint && result.account.username.toLowerCase() !== loginHint.toLowerCase())
    ) {
      throw new Error(t("reverseEtl.accountMismatch"));
    }
    if (!result.accessToken) {
      throw new FabricAuthenticationRequiredError();
    }
    return result.accessToken;
  } catch (error) {
    if (
      !interactive &&
      (error instanceof InteractionRequiredAuthError ||
        (error instanceof BrowserAuthError &&
          (error.errorCode === BrowserAuthErrorCodes.timedOut ||
            error.errorCode === BrowserAuthErrorCodes.noAccountError)))
    ) {
      throw new FabricAuthenticationRequiredError();
    }
    throw error;
  }
};

export const acquireFabricToken = (interactive = false): Promise<string> => acquireToken("fabric", interactive);

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isWorkspace = (value: unknown): value is Pick<FabricWorkspace, "id" | "displayName"> & { type?: unknown } =>
  isRecord(value) && typeof value.id === "string" && value.id.length > 0 && typeof value.displayName === "string";

export const listFabricWorkspaces = async (
  token: string,
  signal: AbortSignal,
  roles?: WorkspaceRole[],
): Promise<FabricWorkspace[]> => {
  const workspaces = new Map<string, FabricWorkspace>();
  const seenTokens = new Set<string>();
  let continuationToken: string | undefined;

  do {
    const url = new URL(`${getFabricEndpoints().api}/workspaces`);
    if (roles?.length) {
      url.searchParams.set("roles", roles.join(","));
    }
    if (continuationToken) {
      url.searchParams.set("continuationToken", continuationToken);
    }
    // Build pagination URLs ourselves so a response cannot redirect the bearer token to another origin.
    const response = await fetch(url.href, {
      headers: { Authorization: `Bearer ${token}` },
      signal,
      redirect: "error",
    });
    if (response.status === 401) {
      throw new FabricAuthenticationRequiredError();
    }
    if (response.status === 403) {
      throw new Error(t("reverseEtl.forbidden"));
    }
    if (response.status === 429) {
      const seconds = response.headers.get("Retry-After");
      throw new Error(
        seconds && /^\d+$/.test(seconds) ? t("reverseEtl.retryAfter", { seconds }) : t("reverseEtl.throttled"),
      );
    }
    if (!response.ok) {
      throw new Error(t("reverseEtl.requestFailed", { status: response.status }));
    }

    const body: unknown = await response.json();
    if (
      !isRecord(body) ||
      !Array.isArray(body.value) ||
      !body.value.every(isWorkspace) ||
      (body.continuationToken !== null &&
        body.continuationToken !== undefined &&
        typeof body.continuationToken !== "string")
    ) {
      throw new Error(t("reverseEtl.invalidResponse"));
    }
    for (const workspace of body.value) {
      workspaces.set(workspace.id, {
        ...workspace,
        type: typeof workspace.type === "string" ? workspace.type : undefined,
      });
    }
    continuationToken = typeof body.continuationToken === "string" ? body.continuationToken : undefined;
    if (continuationToken) {
      if (seenTokens.has(continuationToken)) {
        throw new Error(t("reverseEtl.invalidResponse"));
      }
      seenTokens.add(continuationToken);
    }
  } while (continuationToken);

  return [...workspaces.values()];
};
