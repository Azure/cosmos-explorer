import { BrowserAuthError, BrowserAuthErrorCodes, InteractionRequiredAuthError } from "@azure/msal-browser";
import { AuthType } from "AuthType";
import { configContext, Platform } from "ConfigContext";
import { t } from "Localization/t";
import { userContext } from "UserContext";
import { getMsalInstance } from "Utils/MsalUtils";

const fabricEndpoint = "https://api.fabric.microsoft.com/v1/workspaces";
const fabricScope = "https://api.fabric.microsoft.com/Workspace.Read.All";

export interface FabricWorkspace {
  id: string;
  displayName: string;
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

export const acquireFabricToken = async (interactive = false): Promise<string> => {
  if (!isReverseEtlSupported()) {
    throw new Error(t("reverseEtl.unsupported"));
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
    scopes: [fabricScope],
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

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const isWorkspace = (value: unknown): value is FabricWorkspace =>
  isRecord(value) && typeof value.id === "string" && value.id.length > 0 && typeof value.displayName === "string";

export const listFabricWorkspaces = async (token: string, signal: AbortSignal): Promise<FabricWorkspace[]> => {
  const workspaces = new Map<string, FabricWorkspace>();
  const seenTokens = new Set<string>();
  let continuationToken: string | undefined;

  do {
    const url = new URL(fabricEndpoint);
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
      workspaces.set(workspace.id, workspace);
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
