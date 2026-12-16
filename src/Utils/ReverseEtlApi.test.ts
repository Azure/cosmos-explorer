import { FabricAuthenticationRequiredError, setFabricEnvironment } from "Utils/FabricWorkspaces";
import {
  buildCopyJobContent,
  cancelJobInstance,
  CopyJobSpec,
  createCopyJob,
  createCosmosConnection,
  deleteConnection,
  deleteCopyJob,
  DefinitionPendingError,
  deprovisionWorkspaceIdentity,
  FabricApiError,
  getCopyJobDefinition,
  getCosmosConnectionType,
  getOneLakeColumns,
  getWarehouseEndpoint,
  getWorkspaceIdentity,
  hasWorkspaceIdentity,
  isConnectionForAccount,
  provisionWorkspaceIdentity,
  listConnections,
  listItems,
  listJobInstances,
  listLakehouseTables,
  listOneLakeTables,
  parseCopyJobContent,
  runCopyJob,
  updateCopyJobDefinition,
} from "./ReverseEtlApi";

jest.mock("Utils/MsalUtils", () => ({ getMsalInstance: jest.fn() }));

const workspaceId = "11111111-1111-1111-1111-111111111111";
const itemId = "22222222-2222-2222-2222-222222222222";
const otherId = "33333333-3333-3333-3333-333333333333";
const signal = new AbortController().signal;

const response = (body: unknown, status = 200, requestId: string | null = null): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => (name === "RequestId" ? requestId : null) } as Headers,
    text: async () => (body === undefined ? "" : JSON.stringify(body)),
  }) as Response;

let fetchMock: jest.SpyInstance;
// Drop the AbortSignal: Jest crashes trying to deep-copy it when printing a failed assertion.
const calls = () =>
  fetchMock.mock.calls.map(([url, init]) => {
    const rest: RequestInit = { ...(init as RequestInit) };
    delete rest.signal;
    return { url: url as string, init: rest };
  });

beforeEach(() => {
  // setupTests makes fetch a jest.fn, so spyOn returns it and calls would accumulate across tests.
  fetchMock = jest.spyOn(globalThis, "fetch");
  fetchMock.mockReset();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("requests", () => {
  it("send the bearer token, refuse redirects, and page with client-built URLs", async () => {
    fetchMock
      .mockResolvedValueOnce(
        response({
          value: [{ id: itemId, displayName: "Sales", type: "Lakehouse" }],
          continuationToken: "a/b+c=",
          continuationUri: "https://untrusted.example/next",
        }),
      )
      .mockResolvedValueOnce(response({ value: [{ id: otherId, displayName: "Job", type: "CopyJob" }, { id: 1 }] }));

    await expect(listItems("fabric-token", workspaceId, signal)).resolves.toEqual([
      { id: itemId, displayName: "Sales", type: "Lakehouse" },
      { id: otherId, displayName: "Job", type: "CopyJob" },
    ]);
    expect(calls().map((call) => call.url)).toEqual([
      `https://api.fabric.microsoft.com/v1/workspaces/${workspaceId}/items`,
      `https://api.fabric.microsoft.com/v1/workspaces/${workspaceId}/items?continuationToken=a%2Fb%2Bc%3D`,
    ]);
    expect(calls()[0].init).toEqual(
      expect.objectContaining({ method: "GET", redirect: "error", headers: { Authorization: "Bearer fabric-token" } }),
    );
  });

  it("reject identifiers that are not GUIDs before calling the service", async () => {
    await expect(listItems("token", "../connections", signal)).rejects.toThrow("unexpected response");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("report the Fabric error code, message and request ID", async () => {
    fetchMock.mockResolvedValue(
      response({ errorCode: "InsufficientScopes", message: "Missing CopyJob.Execute.All" }, 403, "request-1"),
    );
    const error = await runCopyJob("token", workspaceId, itemId, signal).catch((e) => e);
    expect(error).toBeInstanceOf(FabricApiError);
    expect(error.message).toBe("HTTP 403 InsufficientScopes Missing CopyJob.Execute.All");
    expect(error.status).toBe(403);
    expect(error.requestId).toBe("request-1");
  });

  it("report OneLake's nested error format", async () => {
    fetchMock.mockResolvedValue(response({ error: { code: "Forbidden", message: "Not authorized" } }, 403));
    await expect(listOneLakeTables("storage-token", workspaceId, itemId, signal)).rejects.toThrow(
      "HTTP 403 Forbidden Not authorized",
    );
  });

  it("ask for interaction on 401", async () => {
    fetchMock.mockResolvedValue(response(undefined, 401));
    await expect(listConnections("token", signal)).rejects.toBeInstanceOf(FabricAuthenticationRequiredError);
  });

  it("call the MSIT Fabric and OneLake hosts when MSIT is selected", async () => {
    const originalNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "development";
    try {
      setFabricEnvironment("msit");
      fetchMock.mockImplementation(async () => response({ value: [], schemas: [] }));
      await listItems("token", workspaceId, signal);
      await listOneLakeTables("storage-token", workspaceId, itemId, signal);
      expect(calls().map((call) => call.url)).toEqual([
        `https://msitapi.fabric.microsoft.com/v1/workspaces/${workspaceId}/items`,
        `https://msit-onelake.table.fabric.microsoft.com/delta/${workspaceId}/${itemId}/api/2.1/unity-catalog/schemas?catalog_name=${itemId}`,
      ]);
    } finally {
      setFabricEnvironment("msit");
      process.env.NODE_ENV = originalNodeEnv;
    }
  });
});

describe("source and column metadata", () => {
  it("lists lakehouse tables through the Fabric API", async () => {
    fetchMock.mockResolvedValue(response({ data: [{ name: "orders" }, { name: "customers" }] }));
    await expect(listLakehouseTables("token", workspaceId, itemId, signal)).resolves.toEqual(["orders", "customers"]);
    expect(calls()[0].url).toBe(
      `https://api.fabric.microsoft.com/v1/workspaces/${workspaceId}/lakehouses/${itemId}/tables`,
    );
  });

  it("lists OneLake tables in every schema, following page tokens", async () => {
    fetchMock
      .mockResolvedValueOnce(response({ schemas: [{ name: "dbo" }, { name: "sales data" }] }))
      .mockResolvedValueOnce(response({ tables: [{ name: "a" }], next_page_token: "p2" }))
      .mockResolvedValueOnce(response({ tables: [{ name: "b" }] }))
      .mockResolvedValueOnce(response({ tables: [{ name: "c" }] }));

    await expect(listOneLakeTables("storage-token", workspaceId, itemId, signal)).resolves.toEqual({
      schemas: 2,
      tables: [
        { schema: "dbo", name: "a" },
        { schema: "dbo", name: "b" },
        { schema: "sales data", name: "c" },
      ],
    });
    const base = `https://onelake.table.fabric.microsoft.com/delta/${workspaceId}/${itemId}/api/2.1/unity-catalog`;
    expect(calls().map((call) => call.url)).toEqual([
      `${base}/schemas?catalog_name=${itemId}`,
      `${base}/tables?catalog_name=${itemId}&schema_name=dbo`,
      `${base}/tables?catalog_name=${itemId}&schema_name=dbo&page_token=p2`,
      `${base}/tables?catalog_name=${itemId}&schema_name=sales%20data`,
    ]);
    expect(calls()[0].init.headers).toEqual({ Authorization: "Bearer storage-token" });
  });

  it("returns column names and data types in column order", async () => {
    fetchMock.mockResolvedValue(
      response({
        columns: [
          { name: "amount", type_text: "decimal(10,2)", type_name: "decimal", position: 1, nullable: true },
          { name: "id", type_name: "string", position: 0, nullable: false },
        ],
      }),
    );
    await expect(
      getOneLakeColumns("storage-token", workspaceId, itemId, { schema: "dbo", name: "order lines" }, signal),
    ).resolves.toEqual([
      { name: "id", type: "string", nullable: false },
      { name: "amount", type: "decimal(10,2)", nullable: true },
    ]);
    expect(calls()[0].url).toBe(
      `https://onelake.table.fabric.microsoft.com/delta/${workspaceId}/${itemId}/api/2.1/unity-catalog/tables/${itemId}.dbo.order%20lines`,
    );
  });
});

describe("connections", () => {
  it("returns the caller's role from the top level of each connection", async () => {
    const connection = { id: itemId, connectionDetails: { type: "CosmosDB" } };
    fetchMock.mockResolvedValue(
      response({
        value: [
          { ...connection, myRole: "Owner" },
          { ...connection, id: otherId, myRole: 1 },
        ],
      }),
    );
    const connections = await listConnections("token", signal);
    expect(connections.map(({ myRole }) => myRole)).toEqual(["Owner", undefined]);
  });

  it("finds the CosmosDB connection type and its credentials", async () => {
    fetchMock.mockResolvedValue(
      response({
        value: [
          { type: "DocumentDB", supportedCredentialTypes: ["Key"] },
          { type: "CosmosDB", supportedCredentialTypes: ["Key", "OAuth2", "WorkspaceIdentity"] },
        ],
      }),
    );
    await expect(getCosmosConnectionType("token", signal)).resolves.toEqual({
      type: "CosmosDB",
      credentialTypes: ["Key", "OAuth2", "WorkspaceIdentity"],
    });
  });

  it("lists connections and recognizes only Cosmos DB connections to this account", async () => {
    fetchMock.mockResolvedValue(
      response({
        value: [
          {
            id: itemId,
            displayName: "Mine",
            connectionDetails: { type: "CosmosDB", path: '{"host":"https://acct.documents.azure.com:443/"}' },
            credentialDetails: { credentialType: "OAuth2" },
          },
          { id: otherId, connectionDetails: { type: "CosmosDB", path: "https://other.documents.azure.com:443/" } },
          { id: workspaceId, displayName: "SQL", connectionDetails: { type: "SQL" } },
          { displayName: "No id", connectionDetails: { type: "CosmosDB" } },
        ],
      }),
    );
    const connections = await listConnections("token", signal);
    expect(connections).toEqual([
      {
        id: itemId,
        displayName: "Mine",
        type: "CosmosDB",
        path: '{"host":"https://acct.documents.azure.com:443/"}',
        credentialType: "OAuth2",
      },
      { id: otherId, displayName: otherId, type: "CosmosDB", path: "https://other.documents.azure.com:443/" },
      { id: workspaceId, displayName: "SQL", type: "SQL", path: undefined },
    ]);
    const endpoint = "https://ACCT.documents.azure.com:443/";
    expect(connections.map((connection) => isConnectionForAccount(connection, endpoint))).toEqual([true, false, false]);
    expect(isConnectionForAccount({ ...connections[1], path: "other.documents.azure.com" }, endpoint)).toBe(false);
    expect(isConnectionForAccount({ ...connections[0], path: "acct.documents.azure.com" }, endpoint)).toBe(true);
    expect(isConnectionForAccount({ ...connections[0], path: "{not json" }, endpoint)).toBe(false);
  });

  it("tells whether a workspace has an identity", async () => {
    fetchMock
      .mockResolvedValueOnce(
        response({ id: workspaceId, workspaceIdentity: { applicationId: itemId, servicePrincipalId: otherId } }),
      )
      .mockResolvedValueOnce(response({ id: workspaceId, workspaceIdentity: null }))
      .mockResolvedValueOnce(
        response({ id: workspaceId, workspaceIdentity: { applicationId: itemId, servicePrincipalId: otherId } }),
      );
    await expect(hasWorkspaceIdentity("token", workspaceId, signal)).resolves.toBe(true);
    await expect(hasWorkspaceIdentity("token", workspaceId, signal)).resolves.toBe(false);
    await expect(getWorkspaceIdentity("token", workspaceId, signal)).resolves.toEqual({
      applicationId: itemId,
      servicePrincipalId: otherId,
    });
    expect(calls()[0].url).toBe(`https://api.fabric.microsoft.com/v1/workspaces/${workspaceId}`);
  });

  describe("provisionWorkspaceIdentity", () => {
    const identity = { applicationId: itemId, servicePrincipalId: otherId };
    const withIdentity = () => response({ id: workspaceId, workspaceIdentity: identity });
    const withoutIdentity = () => response({ id: workspaceId });

    it("returns an existing identity without provisioning another", async () => {
      fetchMock.mockResolvedValue(withIdentity());
      await expect(provisionWorkspaceIdentity("token", workspaceId, signal, 0)).resolves.toEqual({
        identity,
        created: false,
      });
      expect(calls().map((call) => call.init.method)).toEqual(["GET"]);
    });

    it("provisions an identity and waits until the workspace reports it", async () => {
      fetchMock
        .mockResolvedValueOnce(withoutIdentity())
        .mockResolvedValueOnce(response(undefined, 202))
        .mockResolvedValueOnce(withoutIdentity())
        .mockResolvedValueOnce(withIdentity());
      await expect(provisionWorkspaceIdentity("token", workspaceId, signal, 0)).resolves.toEqual({
        identity,
        created: true,
      });
      expect(calls()[1]).toEqual({
        url: `https://api.fabric.microsoft.com/v1/workspaces/${workspaceId}/provisionIdentity`,
        init: expect.objectContaining({ method: "POST" }),
      });
    });

    it("reports a provision that's still pending after polling", async () => {
      fetchMock.mockResolvedValueOnce(withoutIdentity()).mockResolvedValueOnce(response(undefined, 202));
      fetchMock.mockResolvedValue(withoutIdentity());
      await expect(provisionWorkspaceIdentity("token", workspaceId, signal, 0)).resolves.toEqual({ created: true });
    });

    it("surfaces a non-admin's 403", async () => {
      fetchMock
        .mockResolvedValueOnce(withoutIdentity())
        .mockResolvedValueOnce(response({ errorCode: "InsufficientPrivileges", message: "Admin required" }, 403));
      await expect(provisionWorkspaceIdentity("token", workspaceId, signal, 0)).rejects.toThrow(
        "HTTP 403 InsufficientPrivileges Admin required",
      );
    });

    it("deprovisions an identity and waits until the workspace no longer reports it", async () => {
      fetchMock
        .mockResolvedValueOnce(withIdentity())
        .mockResolvedValueOnce(response(undefined, 202))
        .mockResolvedValueOnce(withIdentity())
        .mockResolvedValueOnce(withoutIdentity());
      await expect(deprovisionWorkspaceIdentity("token", workspaceId, signal, 0)).resolves.toBe(true);
      expect(calls()[1]).toEqual({
        url: `https://api.fabric.microsoft.com/v1/workspaces/${workspaceId}/deprovisionIdentity`,
        init: expect.objectContaining({ method: "POST" }),
      });
    });

    it("doesn't call deprovision when there's no identity, and reports one that's still listed", async () => {
      fetchMock.mockResolvedValueOnce(withoutIdentity());
      await expect(deprovisionWorkspaceIdentity("token", workspaceId, signal, 0)).resolves.toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      fetchMock.mockReset();
      fetchMock.mockResolvedValueOnce(withIdentity()).mockResolvedValueOnce(response(undefined, 202));
      fetchMock.mockResolvedValue(withIdentity());
      await expect(deprovisionWorkspaceIdentity("token", workspaceId, signal, 0)).resolves.toBe(false);
    });
  });

  it.each([
    ["OAuth2" as const, { credentialType: "OAuth2", useCallerIdentity: true }],
    ["WorkspaceIdentity" as const, { credentialType: "WorkspaceIdentity" }],
  ])("creates a Cosmos DB connection with %s", async (credential, credentials) => {
    fetchMock.mockResolvedValue(response({ id: otherId }, 201));
    await expect(
      createCosmosConnection("token", "Reverse ETL test", "https://acct.documents.azure.com:443/", credential, signal),
    ).resolves.toBe(otherId);
    const { url, init } = calls()[0];
    expect(url).toBe("https://api.fabric.microsoft.com/v1/connections");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      connectivityType: "ShareableCloud",
      displayName: "Reverse ETL test",
      connectionDetails: {
        type: "CosmosDB",
        creationMethod: "CosmosDB.Contents",
        parameters: [{ dataType: "Text", name: "host", value: "https://acct.documents.azure.com:443/" }],
      },
      privacyLevel: "Organizational",
      credentialDetails: {
        singleSignOnType: "None",
        connectionEncryption: "NotEncrypted",
        skipTestConnection: false,
        credentials,
      },
    });
  });

  it("explains that Fabric doesn't yet accept Entra ID (OAuth2) Cosmos DB connections, keeping the request ID", async () => {
    fetchMock.mockResolvedValue(
      response(
        {
          errorCode: "OAuthNotSupportedForConnection",
          message: "OAuth is not supported for this connection kind",
        },
        400,
        "request-2",
      ),
    );
    const error = await createCosmosConnection("token", "Reverse ETL test", "acct", "OAuth2", signal).catch((e) => e);
    expect(error).toBeInstanceOf(FabricApiError);
    expect(error.message).toMatch(
      /^Fabric doesn't allow creating a Cosmos DB connection that uses your Microsoft Entra ID/,
    );
    expect([error.status, error.requestId, error.code]).toEqual([400, "request-2", "OAuthNotSupportedForConnection"]);
  });

  it("deletes a connection", async () => {
    fetchMock.mockResolvedValue(response(undefined, 200));
    await deleteConnection("token", otherId, signal);
    expect(calls()[0]).toEqual({
      url: `https://api.fabric.microsoft.com/v1/connections/${otherId}`,
      init: expect.objectContaining({ method: "DELETE" }),
    });
  });
});

describe("copy jobs", () => {
  const jobsBase = `https://api.fabric.microsoft.com/v1/workspaces/${workspaceId}`;

  it("uses the supplied description instead of the API checks description", async () => {
    fetchMock.mockResolvedValue(response({ id: itemId }, 201));
    await createCopyJob("token", workspaceId, "Copy orders", signal, { description: "Sales orders" });
    expect(JSON.parse(calls()[0].init.body as string).description).toBe("Sales orders");
  });

  it.each([
    [{ type: "Lakehouse", id: itemId }, "Lakehouse"],
    [{ type: "Warehouse", id: itemId, endpoint: "warehouse.example" }, "DataWarehouse"],
  ] as const)("parses the stored %s definition", (source, sourceType) => {
    const content = buildCopyJobContent({
      workspaceId,
      source,
      table: { schema: "sales", name: "orders" },
      cosmosConnectionId: otherId,
      databaseId: "store",
      containerId: "orders-container",
    });
    expect(parseCopyJobContent(JSON.stringify(content))).toEqual({
      sourceType,
      sourceWorkspaceId: workspaceId,
      sourceItemId: itemId,
      destinationType: "CosmosDb",
      destinationConnectionId: otherId,
      databaseId: "store",
      destinationContainers: ["orders-container"],
      activities: [{ schema: "sales", table: "orders", containerId: "orders-container" }],
    });
  });

  it("ignores non-string fields and activities without both a table and a container", () => {
    const activity = (table: unknown, container: unknown) => ({
      properties: {
        source: { datasetSettings: { table, schema: 1 } },
        destination: { datasetSettings: { container } },
      },
    });
    expect(
      parseCopyJobContent(
        JSON.stringify({
          properties: { source: { connectionSettings: { type: false } } },
          activities: [activity("first", "a"), activity(2, "b"), activity("missing", null), activity("last", "c")],
        }),
      ),
    ).toEqual({
      destinationContainers: ["a", "b", undefined, "c"],
      activities: [
        { table: "first", containerId: "a" },
        { table: "last", containerId: "c" },
      ],
    });
  });

  it("reports the destination container of a file source without a table", () => {
    const content = {
      activities: [
        {
          properties: {
            source: { datasetSettings: { fileName: "orders.csv" } },
            destination: { datasetSettings: { container: "orders" } },
          },
        },
      ],
    };
    expect(parseCopyJobContent(JSON.stringify(content))).toMatchObject({
      destinationContainers: ["orders"],
      activities: [],
    });
  });

  it("rejects malformed JSON and JSON values that aren't objects", () => {
    for (const json of ["{", "null", "[]", "3"]) {
      expect(parseCopyJobContent(json)).toBeUndefined();
    }
  });

  it("distinguishes a pending definition from a failed request", async () => {
    fetchMock.mockResolvedValue(response(undefined, 202));
    await expect(getCopyJobDefinition("token", workspaceId, itemId, signal)).rejects.toBeInstanceOf(
      DefinitionPendingError,
    );
  });

  it("returns the id of a copy job created synchronously", async () => {
    fetchMock.mockResolvedValue(response({ id: itemId, displayName: "Reverse ETL test" }, 201));
    await expect(createCopyJob("token", workspaceId, "Reverse ETL test", signal, { pollMs: 0 })).resolves.toBe(itemId);
    expect(calls()[0].url).toBe(`${jobsBase}/copyJobs`);
    expect(JSON.parse(calls()[0].init.body as string)).not.toHaveProperty("definition");
  });

  it("sends the definition with the create request when given content", async () => {
    fetchMock.mockResolvedValue(response({ id: itemId, displayName: "Reverse ETL test" }, 201));
    const content = { properties: { jobMode: "Batch" }, activities: [{ name: "Café" }] };
    await expect(createCopyJob("token", workspaceId, "Reverse ETL test", signal, { content, pollMs: 0 })).resolves.toBe(
      itemId,
    );
    const body = JSON.parse(calls()[0].init.body as string);
    expect(body.displayName).toBe("Reverse ETL test");
    const [part] = body.definition.parts;
    expect(part).toEqual(expect.objectContaining({ path: "copyjob-content.json", payloadType: "InlineBase64" }));
    expect(JSON.parse(Buffer.from(part.payload, "base64").toString("utf8"))).toEqual(content);
  });

  it("finds a copy job created by a long-running operation by its name", async () => {
    fetchMock
      .mockResolvedValueOnce(response(undefined, 202))
      .mockResolvedValueOnce(response({ value: [] }))
      .mockResolvedValueOnce(
        response({
          value: [
            { id: otherId, displayName: "Reverse ETL test", type: "Lakehouse" },
            { id: itemId, displayName: "Reverse ETL test", type: "CopyJob" },
          ],
        }),
      );
    await expect(createCopyJob("token", workspaceId, "Reverse ETL test", signal, { pollMs: 0 })).resolves.toBe(itemId);
  });

  it("gives up when the created copy job never appears", async () => {
    fetchMock.mockResolvedValueOnce(response(undefined, 202)).mockResolvedValue(response({ value: [] }));
    await expect(
      createCopyJob("token", workspaceId, "Reverse ETL test", signal, { pollMs: 0 }),
    ).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(11);
  });

  it("builds the lakehouse-to-Cosmos DB definition captured from the Fabric UI, as a batch job", () => {
    const spec: CopyJobSpec = {
      workspaceId,
      source: { type: "Lakehouse", id: itemId },
      table: { schema: "", name: "publicholidays" },
      cosmosConnectionId: otherId,
      databaseId: "ef12",
      containerId: "publicholidays",
    };
    const content = buildCopyJobContent(spec) as {
      properties: Record<string, Record<string, unknown>>;
      activities: { properties: Record<string, unknown> }[];
    };
    expect(content.properties.jobMode).toBe("Batch");
    expect(content.properties.source).toEqual({
      type: "LakehouseTable",
      connectionSettings: {
        type: "Lakehouse",
        typeProperties: { workspaceId, artifactId: itemId, rootFolder: "Tables" },
      },
    });
    expect(content.properties.destination).toEqual({
      type: "CosmosDbSqlApiCollection",
      connectionSettings: {
        type: "CosmosDb",
        typeProperties: { database: "ef12" },
        externalReferences: { connection: otherId },
      },
    });
    const activity = content.activities[0].properties;
    expect(activity.source).toEqual(expect.objectContaining({ datasetSettings: { table: "publicholidays" } }));
    expect(activity.destination).toEqual({ writeBehavior: "Upsert", datasetSettings: { container: "publicholidays" } });
    expect(activity.translator).toEqual({ type: "TabularTranslator" });

    const withConnection = buildCopyJobContent({
      ...spec,
      table: { schema: "sales", name: "orders" },
      sourceConnectionId: workspaceId,
    }) as typeof content;
    expect(withConnection.properties.source.connectionSettings).toEqual(
      expect.objectContaining({ externalReferences: { connection: workspaceId } }),
    );
    expect(withConnection.activities[0].properties.source).toEqual(
      expect.objectContaining({ datasetSettings: { schema: "sales", table: "orders" } }),
    );
    expect(() => buildCopyJobContent({ ...spec, cosmosConnectionId: "not-a-guid" })).toThrow("unexpected response");
  });

  it("builds a warehouse source the way the Fabric UI saves it", () => {
    const endpoint = "abc-def.msit-datawarehouse.fabric.microsoft.com";
    const content = buildCopyJobContent({
      workspaceId,
      source: { type: "Warehouse", id: itemId, endpoint },
      table: { schema: "dbo", name: "Medallion" },
      sourceConnectionId: workspaceId,
      cosmosConnectionId: otherId,
      databaseId: "ef12",
      containerId: "warehouse",
    }) as { properties: Record<string, unknown>; activities: { properties: Record<string, unknown> }[] };
    expect(content.properties.source).toEqual({
      type: "DataWarehouseTable",
      connectionSettings: {
        type: "DataWarehouse",
        typeProperties: { workspaceId, artifactId: itemId, endPoint: endpoint },
        externalReferences: { connection: workspaceId },
      },
    });
    expect(content.activities[0].properties.source).toEqual(
      expect.objectContaining({ datasetSettings: { schema: "dbo", table: "Medallion" } }),
    );
  });

  it("reads a warehouse's SQL endpoint host and rejects anything else", async () => {
    const host = "abc-def.msit-datawarehouse.fabric.microsoft.com";
    fetchMock
      .mockResolvedValueOnce(response({ properties: { connectionString: host } }))
      .mockResolvedValueOnce(response({ properties: { connectionInfo: host } }))
      .mockResolvedValueOnce(response({ properties: { connectionString: "Server=evil;Database=x" } }));
    await expect(getWarehouseEndpoint("token", workspaceId, itemId, signal)).resolves.toBe(host);
    await expect(getWarehouseEndpoint("token", workspaceId, itemId, signal)).resolves.toBe(host);
    await expect(getWarehouseEndpoint("token", workspaceId, itemId, signal)).rejects.toThrow("unexpected response");
    expect(calls()[0].url).toBe(`https://api.fabric.microsoft.com/v1/workspaces/${workspaceId}/warehouses/${itemId}`);
  });

  it("sends the definition as UTF-8 base64 in copyjob-content.json", async () => {
    fetchMock.mockResolvedValue(response(undefined, 202));
    const content = { properties: { jobMode: "Batch" }, activities: [{ name: "Café" }] };
    await expect(updateCopyJobDefinition("token", workspaceId, itemId, content, signal)).resolves.toBe(202);
    const { url, init } = calls()[0];
    expect(url).toBe(`${jobsBase}/copyJobs/${itemId}/updateDefinition`);
    const part = JSON.parse(init.body as string).definition.parts[0];
    expect(part).toEqual(expect.objectContaining({ path: "copyjob-content.json", payloadType: "InlineBase64" }));
    expect(JSON.parse(Buffer.from(part.payload, "base64").toString("utf8"))).toEqual(content);
  });

  it("gets a copy job definition and decodes every part as UTF-8, formatting JSON", async () => {
    const content = { properties: { jobMode: "Batch", destination: { type: "CosmosDB" } }, name: "Café" };
    const base64 = (text: string) => Buffer.from(text, "utf8").toString("base64");
    fetchMock.mockResolvedValue(
      response({
        definition: {
          parts: [
            { path: "copyjob-content.json", payload: base64(JSON.stringify(content)), payloadType: "InlineBase64" },
            { path: "notes.txt", payload: base64("not json"), payloadType: "InlineBase64" },
          ],
        },
      }),
    );
    await expect(getCopyJobDefinition("token", workspaceId, itemId, signal)).resolves.toEqual([
      { path: "copyjob-content.json", content: JSON.stringify(content, undefined, 2) },
      { path: "notes.txt", content: "not json" },
    ]);
    expect(calls()[0]).toEqual({
      url: `${jobsBase}/copyJobs/${itemId}/getDefinition`,
      init: expect.objectContaining({ method: "POST" }),
    });
  });

  it("explains a definition request that Fabric turned into a long-running operation", async () => {
    fetchMock.mockResolvedValue(response(undefined, 202));
    await expect(getCopyJobDefinition("token", workspaceId, itemId, signal)).rejects.toThrow("HTTP 202");
  });

  it("runs, lists, cancels and deletes", async () => {
    fetchMock
      .mockResolvedValueOnce(response(undefined, 202))
      .mockResolvedValueOnce(
        response({
          value: [
            {
              id: "older",
              status: "Failed",
              startTimeUtc: "2026-11-27T10:00:00",
              failureReason: { message: "No source" },
            },
            { id: "queued", status: "NotStarted" },
            { id: "newer", status: "Completed", startTimeUtc: "2026-11-27T11:00:00" },
          ],
        }),
      )
      .mockResolvedValueOnce(response(undefined, 202))
      .mockResolvedValueOnce(response(undefined, 200));

    await expect(runCopyJob("token", workspaceId, itemId, signal)).resolves.toBe(202);
    await expect(listJobInstances("token", workspaceId, itemId, signal)).resolves.toEqual([
      { id: "queued", status: "NotStarted", startTimeUtc: undefined, failureReason: undefined },
      { id: "newer", status: "Completed", startTimeUtc: "2026-11-27T11:00:00", failureReason: undefined },
      { id: "older", status: "Failed", startTimeUtc: "2026-11-27T10:00:00", failureReason: "No source" },
    ]);
    await expect(cancelJobInstance("token", workspaceId, itemId, otherId, signal)).resolves.toBe(202);
    await deleteCopyJob("token", workspaceId, itemId, signal);

    expect(calls().map((call) => `${call.init.method} ${call.url}`)).toEqual([
      `POST ${jobsBase}/items/${itemId}/jobs/Execute/instances`,
      `GET ${jobsBase}/items/${itemId}/jobs/instances`,
      `POST ${jobsBase}/items/${itemId}/jobs/instances/${otherId}/cancel`,
      `DELETE ${jobsBase}/copyJobs/${itemId}`,
    ]);
  });
});
