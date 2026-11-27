import {
  AccountInfo,
  AuthenticationResult,
  BrowserAuthError,
  BrowserAuthErrorCodes,
  InteractionRequiredAuthError,
  PublicClientApplication,
} from "@azure/msal-browser";
import { AuthType } from "AuthType";
import { configContext, Platform, updateConfigContext } from "ConfigContext";
import { updateUserContext, userContext } from "UserContext";
import { getMsalInstance } from "Utils/MsalUtils";
import {
  acquireFabricToken,
  FabricAuthenticationRequiredError,
  isReverseEtlSupported,
  listFabricWorkspaces,
} from "./FabricWorkspaces";

jest.mock("Utils/MsalUtils", () => ({ getMsalInstance: jest.fn() }));

const account: AccountInfo = {
  homeAccountId: "user.home-tenant",
  localAccountId: "user",
  environment: "login.microsoftonline.com",
  tenantId: "current-tenant",
  username: "user@example.com",
};

const authenticationResult: AuthenticationResult = {
  authority: "https://login.microsoftonline.com/current-tenant",
  uniqueId: "user",
  tenantId: "current-tenant",
  scopes: ["https://api.fabric.microsoft.com/Workspace.Read.All"],
  account,
  idToken: "",
  idTokenClaims: {},
  accessToken: "fabric-test-token",
  fromCache: true,
  expiresOn: new Date(Date.now() + 3600000),
  tokenType: "Bearer",
  correlationId: "test",
};

const originalContext = { ...userContext };
const originalConfig = { ...configContext };

beforeEach(() => {
  jest.clearAllMocks();
  updateConfigContext({ platform: Platform.Portal, AAD_ENDPOINT: "https://login.microsoftonline.com/" });
  updateUserContext({ apiType: "SQL", authType: AuthType.AAD, tenantId: account.tenantId, userName: account.username });
});

afterEach(() => {
  jest.restoreAllMocks();
  updateUserContext(originalContext);
  updateConfigContext(originalConfig);
  localStorage.removeItem("cachedTenantId");
});

describe("Reverse ETL availability", () => {
  it.each([Platform.Portal, Platform.Hosted])("supports %s with Entra authentication", (platform) => {
    updateConfigContext({ platform });
    expect(isReverseEtlSupported()).toBe(true);
  });

  it.each([Platform.Emulator, Platform.Fabric])("does not support %s", (platform) => {
    updateConfigContext({ platform });
    expect(isReverseEtlSupported()).toBe(false);
  });

  it.each([AuthType.ConnectionString, AuthType.MasterKey, AuthType.ResourceToken, AuthType.EncryptedToken])(
    "does not support hosted %s authentication",
    (authType) => {
      updateConfigContext({ platform: Platform.Hosted });
      updateUserContext({ authType });
      expect(isReverseEtlSupported()).toBe(false);
    },
  );

  it("does not support other APIs or sovereign clouds", () => {
    updateUserContext({ apiType: "Mongo" });
    expect(isReverseEtlSupported()).toBe(false);
    updateUserContext({ apiType: "SQL" });
    updateConfigContext({ AAD_ENDPOINT: "https://login.microsoftonline.us/" });
    expect(isReverseEtlSupported()).toBe(false);
  });
});

describe("acquireFabricToken", () => {
  let instance: PublicClientApplication;

  beforeEach(() => {
    instance = new PublicClientApplication({ auth: { clientId: "test-client" } });
    jest.spyOn(instance, "getAllAccounts").mockReturnValue([account]);
    jest.spyOn(instance, "getActiveAccount").mockReturnValue(account);
    jest.spyOn(instance, "acquireTokenSilent").mockResolvedValue(authenticationResult);
    jest.spyOn(instance, "ssoSilent").mockResolvedValue(authenticationResult);
    jest.spyOn(instance, "acquireTokenPopup").mockResolvedValue(authenticationResult);
    jest.mocked(getMsalInstance).mockResolvedValue(instance);
  });

  it.each([Platform.Portal, Platform.Hosted])("reuses the cached account for Fabric in %s", async (platform) => {
    updateConfigContext({ platform });
    updateUserContext({ aadToken: "cosmos-test-token", authorizationToken: "arm-test-token" });
    await expect(acquireFabricToken()).resolves.toBe("fabric-test-token");
    expect(instance.acquireTokenSilent).toHaveBeenCalledWith(
      expect.objectContaining({
        account,
        scopes: ["https://api.fabric.microsoft.com/Workspace.Read.All"],
        authority: "https://login.microsoftonline.com/current-tenant",
      }),
    );
    expect(instance.acquireTokenPopup).not.toHaveBeenCalled();
    expect(userContext.aadToken).toBe("cosmos-test-token");
    expect(userContext.authorizationToken).toBe("arm-test-token");
  });

  it("uses Portal account hints for SSO instead of an unrelated cached account", async () => {
    jest.spyOn(instance, "getAllAccounts").mockReturnValue([{ ...account, username: "other@example.com" }]);
    await expect(acquireFabricToken()).resolves.toBe("fabric-test-token");
    expect(instance.ssoSilent).toHaveBeenCalledWith(
      expect.objectContaining({ loginHint: account.username, authority: authenticationResult.authority }),
    );
    expect(instance.acquireTokenSilent).not.toHaveBeenCalled();
  });

  it("uses the hosted tenant cache when no tenant is supplied by the host", async () => {
    updateConfigContext({ platform: Platform.Hosted });
    updateUserContext({ tenantId: undefined, userName: undefined });
    localStorage.setItem("cachedTenantId", account.tenantId);
    await expect(acquireFabricToken()).resolves.toBe("fabric-test-token");
  });

  it("does not use the hosted tenant cache in Portal", async () => {
    updateUserContext({ tenantId: undefined });
    localStorage.setItem("cachedTenantId", account.tenantId);
    await expect(acquireFabricToken()).rejects.toThrow("could not be identified");
    expect(instance.acquireTokenSilent).not.toHaveBeenCalled();
  });

  it("does not choose arbitrarily between cached accounts", async () => {
    updateUserContext({ userName: undefined });
    jest.spyOn(instance, "getActiveAccount").mockReturnValue(null);
    jest.spyOn(instance, "getAllAccounts").mockReturnValue([account, { ...account, homeAccountId: "another" }]);
    await expect(acquireFabricToken()).rejects.toThrow("could not be identified");
  });

  it.each([
    new InteractionRequiredAuthError("consent_required"),
    new BrowserAuthError(BrowserAuthErrorCodes.timedOut),
    new BrowserAuthError(BrowserAuthErrorCodes.noAccountError),
  ])("requires explicit interaction after %s", async (error) => {
    jest.spyOn(instance, "acquireTokenSilent").mockRejectedValue(error);
    await expect(acquireFabricToken()).rejects.toBeInstanceOf(FabricAuthenticationRequiredError);
    expect(instance.acquireTokenPopup).not.toHaveBeenCalled();
  });

  it("uses a popup only when explicitly requested", async () => {
    await expect(acquireFabricToken(true)).resolves.toBe("fabric-test-token");
    expect(instance.acquireTokenPopup).toHaveBeenCalledWith(
      expect.objectContaining({ account, scopes: authenticationResult.scopes }),
    );
    expect(instance.acquireTokenSilent).not.toHaveBeenCalled();
  });

  it("surfaces configuration and popup failures", async () => {
    const error = new Error("invalid_scope");
    jest.spyOn(instance, "acquireTokenSilent").mockRejectedValue(error);
    jest.spyOn(instance, "acquireTokenPopup").mockRejectedValue(error);
    await expect(acquireFabricToken()).rejects.toBe(error);
    await expect(acquireFabricToken(true)).rejects.toBe(error);
  });

  it.each([
    { tenantId: "other-tenant" },
    { account: { ...account, homeAccountId: "another-user" } },
    { account: { ...account, username: "other@example.com" } },
  ])("rejects a different or missing identity: %s", async (result) => {
    jest.spyOn(instance, "acquireTokenSilent").mockResolvedValue({ ...authenticationResult, ...result });
    await expect(acquireFabricToken()).rejects.toThrow("different account or tenant");
  });

  it("rejects empty access tokens", async () => {
    jest.spyOn(instance, "acquireTokenSilent").mockResolvedValue({ ...authenticationResult, accessToken: "" });
    await expect(acquireFabricToken()).rejects.toBeInstanceOf(FabricAuthenticationRequiredError);
  });

  it("rejects unsupported sessions before accessing MSAL", async () => {
    updateConfigContext({ platform: Platform.Emulator });
    await expect(acquireFabricToken()).rejects.toThrow("public-cloud");
  });
});

describe("listFabricWorkspaces", () => {
  const workspace = { id: "workspace-1", displayName: "Workspace one" };
  const signal = new AbortController().signal;
  const response = (body: unknown, status = 200, retryAfter: string | null = null): Response =>
    ({
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (name: string) => (name === "Retry-After" ? retryAfter : null) } as Headers,
      json: async () => body,
    }) as Response;

  it("lists every page with the Fabric token and deduplicates workspace IDs", async () => {
    const fetchMock = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        response({
          value: [workspace],
          continuationToken: "next/+token=",
          continuationUri: "https://untrusted.example/workspaces",
        }),
      )
      .mockResolvedValueOnce(response({ value: [workspace, { id: "workspace-2", displayName: "Personal" }] }));
    await expect(listFabricWorkspaces("fabric-test-token", signal)).resolves.toEqual([
      workspace,
      { id: "workspace-2", displayName: "Personal" },
    ]);
    expect(fetchMock).toHaveBeenNthCalledWith(1, "https://api.fabric.microsoft.com/v1/workspaces", {
      headers: { Authorization: "Bearer fabric-test-token" },
      signal,
      redirect: "error",
    });
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://api.fabric.microsoft.com/v1/workspaces?continuationToken=next%2F%2Btoken%3D",
      expect.any(Object),
    );
  });

  it("returns an empty list for an empty response", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValue(response({ value: [] }));
    await expect(listFabricWorkspaces("token", signal)).resolves.toEqual([]);
  });

  it.each([
    null,
    {},
    { value: [null] },
    { value: [{ id: 7, displayName: "Invalid" }] },
    { value: [{ id: "id" }] },
    { value: [], continuationToken: 1 },
  ])("rejects malformed responses: %s", async (body) => {
    jest.spyOn(globalThis, "fetch").mockResolvedValue(response(body));
    await expect(listFabricWorkspaces("token", signal)).rejects.toThrow("invalid workspace response");
  });

  it("stops pagination loops", async () => {
    const fetchMock = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(response({ value: [workspace], continuationToken: "repeated" }));
    await expect(listFabricWorkspaces("token", signal)).rejects.toThrow("invalid workspace response");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    [401, "authorization requires interaction"],
    [403, "Fabric denied access"],
    [429, "Fabric is throttling requests"],
    [500, "HTTP 500"],
  ])("surfaces HTTP %s", async (status, message) => {
    jest.spyOn(globalThis, "fetch").mockResolvedValue(response({}, status));
    await expect(listFabricWorkspaces("token", signal)).rejects.toThrow(message);
  });

  it("shows Retry-After when throttled", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValue(response({}, 429, "30"));
    await expect(listFabricWorkspaces("token", signal)).rejects.toThrow("after 30 seconds");
  });

  it("propagates network and cancellation errors without returning partial data", async () => {
    const error = new DOMException("Aborted", "AbortError");
    jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(response({ value: [workspace], continuationToken: "next" }))
      .mockRejectedValueOnce(error);
    await expect(listFabricWorkspaces("token", signal)).rejects.toBe(error);
  });
});
