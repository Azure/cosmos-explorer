import { HTTPMethod, ResourceType } from "@azure/cosmos";
import { PortalBackendEndpoints } from "Common/Constants";
import { CosmosDbArtifactType } from "Contracts/FabricMessagesContract";
import { Keys, t } from "Localization";
import { AuthType } from "../AuthType";
import { configContext, Platform, resetConfigContext, updateConfigContext } from "../ConfigContext";
import { updateUserContext, userContext } from "../UserContext";
import { endpoint, isEndpointDiscoveryEnabled, requestPlugin, tokenProvider } from "./CosmosClient";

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
