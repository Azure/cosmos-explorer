import { HTTPMethod, ResourceType } from "@azure/cosmos";
import { PortalBackendEndpoints } from "Common/Constants";
import { CosmosDbArtifactType } from "Contracts/FabricMessagesContract";
import { useDialog } from "Explorer/Controls/Dialog";
import { Keys, t } from "Localization";
import * as NotificationConsoleUtils from "Utils/NotificationConsoleUtils";
import { AuthType } from "../AuthType";
import { configContext, Platform, resetConfigContext, updateConfigContext } from "../ConfigContext";
import { updateUserContext, userContext } from "../UserContext";
import {
  endpoint,
  getTokenFromAuthService,
  isEndpointDiscoveryEnabled,
  requestPlugin,
  tokenProvider,
} from "./CosmosClient";

describe("tokenProvider", () => {
  const request = () =>
    tokenProvider({
      verb: HTTPMethod.get,
      resourceType: ResourceType.database,
      resourceId: "foo",
      path: "/dbs/foo",
      headers: {},
    });
  const { authType, accessToken } = userContext;
  const originalFetch = window.fetch;

  beforeEach(() => {
    delete window.dataExplorer;
    resetConfigContext();
    updateUserContext({ authType: AuthType.EncryptedToken, accessToken: "test-token" });
    window.fetch = jest.fn().mockImplementation(() => {
      return {
        ok: true,
        status: 200,
        json: () => ({ PrimaryReadWriteToken: "signed", XDate: new Date().toUTCString() }),
        headers: new Map(),
      };
    });
  });

  afterEach(() => {
    updateUserContext({ authType, accessToken });
    window.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it.each([
    { authType: AuthType.AAD, accessToken: undefined },
    { authType: AuthType.AAD, accessToken: "test-token" },
    { authType: AuthType.EncryptedToken, accessToken: undefined },
    { authType: AuthType.EncryptedToken, accessToken: "" },
  ])("rejects invalid signing credentials without calling the backend (case %#)", async (context) => {
    updateUserContext(context);
    await expect(request()).rejects.toThrow(t(Keys.common.missingAccountCredentials));
    expect(window.fetch).not.toHaveBeenCalled();
  });

  it("builds the correct URL in production", async () => {
    updateConfigContext({
      PORTAL_BACKEND_ENDPOINT: PortalBackendEndpoints.Prod,
    });
    await expect(request()).resolves.toBe("signed");
    expect(window.fetch).toHaveBeenCalledWith(
      `${configContext.PORTAL_BACKEND_ENDPOINT}/api/connectionstring/runtimeproxy/authorizationtokens`,
      expect.any(Object),
    );
  });

  it("builds the correct URL in dev", async () => {
    updateConfigContext({
      PORTAL_BACKEND_ENDPOINT: PortalBackendEndpoints.Development,
    });
    await expect(request()).resolves.toBe("signed");
    expect(window.fetch).toHaveBeenCalledWith(
      `${configContext.PORTAL_BACKEND_ENDPOINT}/api/connectionstring/runtimeproxy/authorizationtokens`,
      expect.any(Object),
    );
  });

  it("shows an actionable notification and dialog when authorization is rejected", async () => {
    updateUserContext({
      dataPlaneRbacEnabled: false,
      features: {
        ...userContext.features,
        enableAadDataPlane: false,
      },
    });
    window.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      statusText: "Unauthorized",
    });
    const logConsoleError = jest.spyOn(NotificationConsoleUtils, "logConsoleError").mockImplementation();
    const showOkModalDialog = jest.spyOn(useDialog.getState(), "showOkModalDialog").mockImplementation();

    await expect(getTokenFromAuthService("GET", "dbs", "foo")).rejects.toThrow(
      "The authorization request was rejected. Refresh the Azure portal page and try again.",
    );

    expect(logConsoleError).toHaveBeenCalledWith(
      expect.stringContaining(
        "Failed to get authorization headers for dbs: The authorization request was rejected. Refresh the Azure portal page and try again.",
      ),
    );
    expect(showOkModalDialog).toHaveBeenCalledWith(
      "Unable to access your Azure Cosmos DB account",
      expect.stringContaining("Microsoft.DocumentDB/databaseAccounts/listKeys/action"),
    );
  });

  it("recommends data-plane RBAC when Entra ID authentication is enabled", async () => {
    updateUserContext({
      features: {
        ...userContext.features,
        enableAadDataPlane: true,
      },
    });
    window.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      statusText: "Unauthorized",
    });
    jest.spyOn(NotificationConsoleUtils, "logConsoleError").mockImplementation();
    const showOkModalDialog = jest.spyOn(useDialog.getState(), "showOkModalDialog").mockImplementation();

    await expect(getTokenFromAuthService("GET", "dbs", "foo")).rejects.toThrow(
      "make sure your user or group has a Cosmos DB data-plane RBAC role assigned",
    );
    expect(showOkModalDialog).toHaveBeenCalledWith(
      "Unable to access your Azure Cosmos DB account",
      expect.stringContaining("account, database, or container scope"),
    );
  });

  it("reports the HTTP status for other authorization service failures", async () => {
    window.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 503,
      statusText: "Service Unavailable",
    });
    const logConsoleError = jest.spyOn(NotificationConsoleUtils, "logConsoleError").mockImplementation();

    await expect(getTokenFromAuthService("GET", "dbs", "foo")).rejects.toThrow(
      "The authorization request failed with status 503 Service Unavailable.",
    );
    expect(logConsoleError).toHaveBeenCalledWith(
      "Failed to get authorization headers for dbs: The authorization request failed with status 503 Service Unavailable.",
    );
  });
});

describe("endpoint", () => {
  it("falls back to _databaseAccount", () => {
    updateUserContext({
      databaseAccount: {
        id: "foo",
        name: "foo",
        location: "foo",
        type: "foo",
        kind: "foo",
        properties: {
          documentEndpoint: "bar",
          gremlinEndpoint: "foo",
          tableEndpoint: "foo",
          cassandraEndpoint: "foo",
        },
      },
    });
    expect(endpoint()).toEqual("bar");
  });
  it("uses _endpoint if set", () => {
    updateUserContext({
      endpoint: "baz",
    });
    expect(endpoint()).toEqual("baz");
  });
});

describe("isEndpointDiscoveryEnabled", () => {
  beforeEach(() => {
    resetConfigContext();
    updateUserContext({
      fabricContext: undefined,
      selectedRegionalEndpoint: undefined,
    });
  });

  it("disables endpoint discovery for Fabric native", () => {
    updateConfigContext({ platform: Platform.Fabric });
    updateUserContext({
      fabricContext: {
        artifactType: CosmosDbArtifactType.NATIVE,
        artifactInfo: undefined,
        databaseName: "database",
        fabricClientRpcVersion: "1.0",
        isReadOnly: false,
        isVisible: true,
      },
    });

    expect(isEndpointDiscoveryEnabled()).toBe(false);
  });

  it("enables endpoint discovery when no regional endpoint is selected outside Fabric native", () => {
    updateConfigContext({ platform: Platform.Hosted });

    expect(isEndpointDiscoveryEnabled()).toBe(true);
  });
});

describe("requestPlugin", () => {
  beforeEach(() => {
    resetConfigContext();
  });

  describe("Hosted", () => {
    it("builds a proxy URL in development", () => {
      const next = jest.fn();
      updateConfigContext({
        platform: Platform.Hosted,
        PORTAL_BACKEND_ENDPOINT: "https://localhost:1234",
        PROXY_PATH: "/proxy",
      });
      const headers = {};
      const endpoint = "https://docs.azure.com";
      const path = "/dbs/foo";
      requestPlugin({ endpoint, headers, path } as any, undefined, next as any);
      expect(next.mock.calls[0][0]).toMatchSnapshot();
    });
  });

  describe("Emulator", () => {
    it("builds a url for emulator proxy via webpack", () => {
      const next = jest.fn();
      updateConfigContext({ platform: Platform.Emulator, PROXY_PATH: "/proxy" });
      const headers = {};
      const endpoint = "";
      const path = "/dbs/foo";
      requestPlugin({ endpoint, headers, path } as any, undefined, next as any);
      expect(next.mock.calls[0][0]).toMatchSnapshot();
    });
  });
});
