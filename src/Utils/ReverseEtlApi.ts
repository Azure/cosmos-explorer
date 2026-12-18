import { t } from "Localization/t";
import { FabricAuthenticationRequiredError, getFabricEndpoints, isRecord } from "Utils/FabricWorkspaces";

const maxPages = 50;

export const testItemPrefix = "Reverse ETL test";

export class FabricApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly requestId?: string,
    public readonly code?: string,
  ) {
    super(message);
    this.name = "FabricApiError";
  }
}

export class DefinitionPendingError extends Error {
  name = "DefinitionPendingError";
}

export interface FabricItem {
  id: string;
  displayName: string;
  type: string;
}

export interface OneLakeTable {
  schema: string;
  name: string;
}

export interface ColumnInfo {
  name: string;
  type: string;
  nullable?: boolean;
}

export interface JobInstance {
  id: string;
  status: string;
  startTimeUtc?: string;
  endTimeUtc?: string;
  failureReason?: string;
}

// OAuth2 signs in as the user who creates the connection (their Microsoft Entra ID); account keys aren't supported.
export type ConnectionCredential = "OAuth2" | "WorkspaceIdentity";

interface ApiResponse {
  status: number;
  body: unknown;
}

const guid = (value: string): string => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    throw new Error(t("reverseEtl.invalidResponse"));
  }
  return value;
};

const stringField = (record: Record<string, unknown>, key: string): string | undefined =>
  typeof record[key] === "string" ? (record[key] as string) : undefined;

const request = async (
  base: string,
  token: string,
  path: string,
  signal: AbortSignal,
  init: { method?: string; body?: unknown; cache?: RequestCache } = {},
): Promise<ApiResponse> => {
  const response = await fetch(`${base}${path}`, {
    method: init.method ?? "GET",
    cache: init.cache,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal,
    // A redirect must never forward the bearer token to another origin.
    redirect: "error",
  });
  const text = await response.text();
  let body: unknown = undefined;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = text;
  }
  if (response.status === 401) {
    throw new FabricAuthenticationRequiredError();
  }
  if (!response.ok) {
    // Fabric returns { errorCode, message }; OneLake returns { error: { code, message } }.
    const error = isRecord(body) ? (isRecord(body.error) ? body.error : body) : {};
    const code = stringField(error, "errorCode") ?? stringField(error, "code");
    throw new FabricApiError(
      t("reverseEtl.checks.httpError", {
        status: response.status,
        code: code ?? "",
        message: stringField(error, "message") ?? "",
      }),
      response.status,
      response.headers.get("RequestId") ?? undefined,
      code,
    );
  }
  return { status: response.status, body };
};

// Builds every page URL from fixed paths; continuationUri from responses is never followed.
const listAll = async (
  token: string,
  path: string,
  signal: AbortSignal,
  options: {
    key?: string;
    base?: string;
    tokenParam?: string;
    nextField?: string;
    cache?: RequestCache;
  } = {},
): Promise<Record<string, unknown>[]> => {
  const {
    key = "value",
    base = getFabricEndpoints().api,
    tokenParam = "continuationToken",
    nextField = "continuationToken",
    cache,
  } = options;
  const results: Record<string, unknown>[] = [];
  let next: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const separator = path.includes("?") ? "&" : "?";
    const { body } = await request(
      base,
      token,
      next ? `${path}${separator}${tokenParam}=${encodeURIComponent(next)}` : path,
      signal,
      { cache },
    );
    if (!isRecord(body) || (body[key] !== undefined && body[key] !== null && !Array.isArray(body[key]))) {
      throw new Error(t("reverseEtl.invalidResponse"));
    }
    results.push(...((body[key] as unknown[] | undefined) ?? []).filter(isRecord));
    const nextToken = stringField(body, nextField);
    if (!nextToken || nextToken === next) {
      return results;
    }
    next = nextToken;
  }
  return results;
};

const delay = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true },
    );
  });

const toItem = (record: Record<string, unknown>): FabricItem | undefined => {
  const id = stringField(record, "id");
  const displayName = stringField(record, "displayName");
  const type = stringField(record, "type");
  return id && displayName && type ? { id, displayName, type } : undefined;
};

export const listItems = async (token: string, workspaceId: string, signal: AbortSignal): Promise<FabricItem[]> =>
  (await listAll(token, `/workspaces/${guid(workspaceId)}/items`, signal))
    .map(toItem)
    .filter((item): item is FabricItem => !!item);

export interface WorkspaceIdentity {
  applicationId: string;
  // The Entra service principal object ID, which Cosmos DB role assignments use as principalId.
  servicePrincipalId: string;
}

export const getWorkspaceIdentity = async (
  token: string,
  workspaceId: string,
  signal: AbortSignal,
): Promise<WorkspaceIdentity | undefined> => {
  const { body } = await request(getFabricEndpoints().api, token, `/workspaces/${guid(workspaceId)}`, signal);
  const identity = isRecord(body) && isRecord(body.workspaceIdentity) ? body.workspaceIdentity : undefined;
  const applicationId = identity && stringField(identity, "applicationId");
  const servicePrincipalId = identity && stringField(identity, "servicePrincipalId");
  return applicationId && servicePrincipalId
    ? { applicationId: guid(applicationId), servicePrincipalId: guid(servicePrincipalId) }
    : undefined;
};

// Workspace-identity connections can only authenticate when the workspace has an identity.
export const hasWorkspaceIdentity = async (token: string, workspaceId: string, signal: AbortSignal): Promise<boolean> =>
  !!(await getWorkspaceIdentity(token, workspaceId, signal));

// Requires a workspace Admin. Returns the existing identity instead of provisioning a second one.
// The browser can't read Location on a 202, so a long-running provision is resolved by polling the workspace.
export const provisionWorkspaceIdentity = async (
  token: string,
  workspaceId: string,
  signal: AbortSignal,
  pollMs = 3000,
): Promise<{ identity?: WorkspaceIdentity; created: boolean }> => {
  const existing = await getWorkspaceIdentity(token, workspaceId, signal);
  if (existing) {
    return { identity: existing, created: false };
  }
  await request(getFabricEndpoints().api, token, `/workspaces/${guid(workspaceId)}/provisionIdentity`, signal, {
    method: "POST",
  });
  for (let attempt = 0; attempt < 20; attempt++) {
    const identity = await getWorkspaceIdentity(token, workspaceId, signal);
    if (identity) {
      return { identity, created: true };
    }
    await delay(pollMs, signal);
  }
  return { created: true };
};

// Requires a workspace Admin. Connections that use this workspace's identity stop working once it's gone.
// Like provisioning, a 202 is resolved by polling the workspace. Returns false if it was still present after polling.
export const deprovisionWorkspaceIdentity = async (
  token: string,
  workspaceId: string,
  signal: AbortSignal,
  pollMs = 3000,
): Promise<boolean> => {
  if (!(await getWorkspaceIdentity(token, workspaceId, signal))) {
    return true;
  }
  await request(getFabricEndpoints().api, token, `/workspaces/${guid(workspaceId)}/deprovisionIdentity`, signal, {
    method: "POST",
  });
  for (let attempt = 0; attempt < 20; attempt++) {
    if (!(await getWorkspaceIdentity(token, workspaceId, signal))) {
      return true;
    }
    await delay(pollMs, signal);
  }
  return false;
};

export const listLakehouseTables = async (
  token: string,
  workspaceId: string,
  lakehouseId: string,
  signal: AbortSignal,
): Promise<string[]> =>
  (
    await listAll(token, `/workspaces/${guid(workspaceId)}/lakehouses/${guid(lakehouseId)}/tables`, signal, {
      key: "data",
    })
  )
    .map((table) => stringField(table, "name"))
    .filter((name): name is string => !!name);

const oneLakePath = (workspaceId: string, itemId: string) =>
  `/${guid(workspaceId)}/${guid(itemId)}/api/2.1/unity-catalog`;

const oneLakeList = (storageToken: string, path: string, key: string, signal: AbortSignal) =>
  listAll(storageToken, path, signal, {
    key,
    base: getFabricEndpoints().oneLake,
    tokenParam: "page_token",
    nextField: "next_page_token",
  });

export const listOneLakeTables = async (
  storageToken: string,
  workspaceId: string,
  itemId: string,
  signal: AbortSignal,
): Promise<{ schemas: number; tables: OneLakeTable[] }> => {
  const base = oneLakePath(workspaceId, itemId);
  const schemas = (await oneLakeList(storageToken, `${base}/schemas?catalog_name=${itemId}`, "schemas", signal))
    .map((schema) => stringField(schema, "name"))
    .filter((name): name is string => !!name);
  const tables: OneLakeTable[] = [];
  for (const schema of schemas) {
    const path = `${base}/tables?catalog_name=${itemId}&schema_name=${encodeURIComponent(schema)}`;
    for (const table of await oneLakeList(storageToken, path, "tables", signal)) {
      const name = stringField(table, "name");
      if (name) {
        tables.push({ schema, name });
      }
    }
  }
  return { schemas: schemas.length, tables };
};

export const getOneLakeColumns = async (
  storageToken: string,
  workspaceId: string,
  itemId: string,
  table: OneLakeTable,
  signal: AbortSignal,
): Promise<ColumnInfo[]> => {
  const fullName = [itemId, table.schema, table.name].map(encodeURIComponent).join(".");
  const { body } = await request(
    getFabricEndpoints().oneLake,
    storageToken,
    `${oneLakePath(workspaceId, itemId)}/tables/${fullName}`,
    signal,
  );
  if (!isRecord(body) || !Array.isArray(body.columns)) {
    throw new Error(t("reverseEtl.invalidResponse"));
  }
  return body.columns
    .filter(isRecord)
    .sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0))
    .map((column) => ({
      name: stringField(column, "name") ?? "",
      type: stringField(column, "type_text") ?? stringField(column, "type_name") ?? "",
      nullable: typeof column.nullable === "boolean" ? column.nullable : undefined,
    }));
};

export const getCosmosConnectionType = async (
  token: string,
  signal: AbortSignal,
): Promise<{ type: string; credentialTypes: string[] } | undefined> => {
  const type = (await listAll(token, "/connections/supportedConnectionTypes", signal)).find(
    (connectionType) => connectionType.type === "CosmosDB",
  );
  return type
    ? {
        type: "CosmosDB",
        credentialTypes: Array.isArray(type.supportedCredentialTypes)
          ? type.supportedCredentialTypes.filter((value): value is string => typeof value === "string")
          : [],
      }
    : undefined;
};

export interface FabricConnection {
  id: string;
  displayName: string;
  type: string;
  path?: string;
  credentialType?: string;
  myRole?: string;
}

export const listConnections = async (token: string, signal: AbortSignal): Promise<FabricConnection[]> =>
  (await listAll(token, "/connections", signal)).flatMap((connection) => {
    const id = stringField(connection, "id");
    const details = isRecord(connection.connectionDetails) ? connection.connectionDetails : {};
    const credentials = isRecord(connection.credentialDetails) ? connection.credentialDetails : {};
    const type = stringField(details, "type");
    return id && type
      ? [
          {
            id,
            displayName: stringField(connection, "displayName") ?? id,
            type,
            path: stringField(details, "path"),
            credentialType: stringField(credentials, "credentialType"),
            myRole: stringField(connection, "myRole"),
          },
        ]
      : [];
  });

// Fabric returns some connection paths as JSON, for example {"host":"https://acct.documents.azure.com:443/"}.
const hostOf = (value: string): string | undefined => {
  let address = value.trim();
  if (address.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(address);
      address = isRecord(parsed) ? stringField(parsed, "host") ?? "" : "";
    } catch {
      return undefined;
    }
  }
  try {
    return address
      ? new URL(address.includes("://") ? address : `https://${address}`).hostname.toLowerCase()
      : undefined;
  } catch {
    return undefined;
  }
};

// A copy job writes wherever its connection points, so only connections to this account may be used.
export const isConnectionForAccount = (connection: FabricConnection, documentEndpoint: string): boolean => {
  const host = hostOf(documentEndpoint);
  return connection.type === "CosmosDB" && !!connection.path && !!host && hostOf(connection.path) === host;
};

export const createCosmosConnection = async (
  token: string,
  displayName: string,
  host: string,
  credential: ConnectionCredential,
  signal: AbortSignal,
): Promise<string> => {
  let body: unknown;
  try {
    ({ body } = await request(getFabricEndpoints().api, token, "/connections", signal, {
      method: "POST",
      body: {
        connectivityType: "ShareableCloud",
        displayName,
        connectionDetails: {
          type: "CosmosDB",
          creationMethod: "CosmosDB.Contents",
          parameters: [{ dataType: "Text", name: "host", value: host }],
        },
        privacyLevel: "Organizational",
        credentialDetails: {
          singleSignOnType: "None",
          connectionEncryption: "NotEncrypted",
          skipTestConnection: false,
          // Undocumented: Fabric requires useCallerIdentity, and only accepts true, for OAuth2 credentials.
          credentials:
            credential === "OAuth2"
              ? { credentialType: "OAuth2", useCallerIdentity: true }
              : { credentialType: "WorkspaceIdentity" },
        },
      },
    }));
  } catch (error) {
    // As of 2026-12, Fabric rejects OAuth2 for the CosmosDB connection kind through this API.
    if (error instanceof FabricApiError && error.code === "OAuthNotSupportedForConnection") {
      throw new FabricApiError(
        t("reverseEtl.checks.oauthConnectionNotSupported"),
        error.status,
        error.requestId,
        error.code,
      );
    }
    throw error;
  }
  const id = isRecord(body) ? stringField(body, "id") : undefined;
  if (!id) {
    throw new Error(t("reverseEtl.invalidResponse"));
  }
  return guid(id);
};

export const deleteConnection = async (token: string, connectionId: string, signal: AbortSignal): Promise<void> => {
  await request(getFabricEndpoints().api, token, `/connections/${guid(connectionId)}`, signal, { method: "DELETE" });
};

// The warehouse's SQL endpoint host, which copy job warehouse sources reference.
export const getWarehouseEndpoint = async (
  token: string,
  workspaceId: string,
  warehouseId: string,
  signal: AbortSignal,
): Promise<string> => {
  const { body } = await request(
    getFabricEndpoints().api,
    token,
    `/workspaces/${guid(workspaceId)}/warehouses/${guid(warehouseId)}`,
    signal,
  );
  const properties = isRecord(body) && isRecord(body.properties) ? body.properties : {};
  const endpoint = stringField(properties, "connectionString") ?? stringField(properties, "connectionInfo");
  // A host name only: anything else would be written into the copy job as-is.
  if (!endpoint || !/^[a-z0-9.-]+$/i.test(endpoint)) {
    throw new Error(t("reverseEtl.invalidResponse"));
  }
  return endpoint;
};

const encodeBase64 = (text: string): string =>
  btoa(Array.from(new TextEncoder().encode(text), (byte) => String.fromCharCode(byte)).join(""));

const definitionPayload = (content: Record<string, unknown>) => ({
  parts: [
    {
      path: "copyjob-content.json",
      payload: encodeBase64(JSON.stringify(content)),
      payloadType: "InlineBase64",
    },
  ],
});

// The browser can't read Location on 202 responses (Fabric only exposes RequestId and Date),
// so a long-running create is resolved by finding the item by name.
// With content, the job is created already configured, so no unconfigured job is left behind if the next call fails.
export const createCopyJob = async (
  token: string,
  workspaceId: string,
  displayName: string,
  signal: AbortSignal,
  {
    content,
    pollMs = 3000,
    description,
  }: { content?: Record<string, unknown>; pollMs?: number; description?: string } = {},
): Promise<string | undefined> => {
  const { body } = await request(getFabricEndpoints().api, token, `/workspaces/${guid(workspaceId)}/copyJobs`, signal, {
    method: "POST",
    body: {
      displayName,
      description: description ?? "Created by the Data Explorer Reverse ETL API checks.",
      ...(content ? { definition: definitionPayload(content) } : {}),
    },
  });
  const id = isRecord(body) ? stringField(body, "id") : undefined;
  if (id) {
    return guid(id);
  }
  for (let attempt = 0; attempt < 10; attempt++) {
    await delay(pollMs, signal);
    const created = (await listItems(token, workspaceId, signal)).find(
      (item) => item.type === "CopyJob" && item.displayName === displayName,
    );
    if (created) {
      return created.id;
    }
  }
  return undefined;
};

export type CopyJobSource = { type: "Lakehouse"; id: string } | { type: "Warehouse"; id: string; endpoint: string };

export interface CopyJobSpec {
  workspaceId: string;
  source: CopyJobSource;
  table: OneLakeTable;
  sourceConnectionId?: string;
  cosmosConnectionId: string;
  databaseId: string;
  containerId: string;
}

// Source settings as the Fabric UI saves them for each item type.
const sourceSettings = (spec: CopyJobSpec): Record<string, unknown> => {
  const workspaceId = guid(spec.workspaceId);
  const artifactId = guid(spec.source.id);
  const connection = spec.sourceConnectionId
    ? { externalReferences: { connection: guid(spec.sourceConnectionId) } }
    : {};
  return spec.source.type === "Warehouse"
    ? {
        type: "DataWarehouseTable",
        connectionSettings: {
          type: "DataWarehouse",
          typeProperties: { workspaceId, artifactId, endPoint: spec.source.endpoint },
          ...connection,
        },
      }
    : {
        type: "LakehouseTable",
        connectionSettings: {
          type: "Lakehouse",
          typeProperties: { workspaceId, artifactId, rootFolder: "Tables" },
          ...connection,
        },
      };
};

// Mirrors lakehouse- and warehouse-to-Cosmos DB copy jobs configured in the Fabric UI, as a one-off batch upsert.
// Mappings are left out so Fabric maps columns by name.
export const buildCopyJobContent = (spec: CopyJobSpec): Record<string, unknown> => ({
  properties: {
    jobMode: "Batch",
    source: sourceSettings(spec),
    destination: {
      type: "CosmosDbSqlApiCollection",
      connectionSettings: {
        type: "CosmosDb",
        typeProperties: { database: spec.databaseId },
        externalReferences: { connection: guid(spec.cosmosConnectionId) },
      },
    },
    policy: { timeout: "0.12:00:00", retry: 0 },
  },
  activities: [
    {
      properties: {
        source: {
          datasetSettings: { ...(spec.table.schema ? { schema: spec.table.schema } : {}), table: spec.table.name },
          partitionSettings: { partitionOption: "None" },
        },
        destination: { writeBehavior: "Upsert", datasetSettings: { container: spec.containerId } },
        enableStaging: false,
        translator: { type: "TabularTranslator" },
        typeConversionSettings: { typeConversion: { allowDataTruncation: true, treatBooleanAsNumber: false } },
      },
    },
  ],
});

const pick = (value: unknown, ...keys: (string | number)[]): unknown =>
  keys.reduce<unknown>(
    (current, key) =>
      Array.isArray(current) || isRecord(current) ? (current as Record<string, unknown>)[key] : undefined,
    value,
  );

export interface CopyJobActivitySummary {
  schema?: string;
  table: string;
  containerId: string;
}

export interface CopyJobContentSummary {
  sourceType?: string;
  sourceWorkspaceId?: string;
  sourceItemId?: string;
  destinationType?: string;
  destinationConnectionId?: string;
  databaseId?: string;
  destinationContainers: (string | undefined)[];
  activities: CopyJobActivitySummary[];
}

export const parseCopyJobContent = (json: string): CopyJobContentSummary | undefined => {
  let content: unknown;
  try {
    content = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (!isRecord(content) || Array.isArray(content)) {
    return undefined;
  }
  const pickString = (value: unknown, ...keys: string[]): string | undefined => {
    const field = pick(value, ...keys);
    return typeof field === "string" ? field : undefined;
  };
  const source = pick(content, "properties", "source", "connectionSettings");
  const destination = pick(content, "properties", "destination", "connectionSettings");
  const destinationContainers: (string | undefined)[] = [];
  const activities: CopyJobActivitySummary[] = [];
  for (const activity of Array.isArray(content.activities) ? content.activities : []) {
    const sourceDataset = pick(activity, "properties", "source", "datasetSettings");
    const table = pickString(sourceDataset, "table");
    const containerId = pickString(activity, "properties", "destination", "datasetSettings", "container");
    destinationContainers.push(containerId);
    if (table !== undefined && containerId !== undefined) {
      activities.push({ schema: pickString(sourceDataset, "schema"), table, containerId });
    }
  }
  return {
    sourceType: pickString(source, "type"),
    sourceWorkspaceId: pickString(source, "typeProperties", "workspaceId"),
    sourceItemId: pickString(source, "typeProperties", "artifactId"),
    destinationType: pickString(destination, "type"),
    destinationConnectionId: pickString(destination, "externalReferences", "connection"),
    databaseId: pickString(destination, "typeProperties", "database"),
    destinationContainers,
    activities,
  };
};

// Summarizes a stored copyjob-content.json as "table → database / container", or undefined when it has no copy.
export const describeCopyJobContent = (json: string): string | undefined => {
  let content: unknown;
  try {
    content = JSON.parse(json);
  } catch {
    return undefined;
  }
  const activity = pick(content, "activities", 0, "properties");
  const table = pick(activity, "source", "datasetSettings", "table");
  const container = pick(activity, "destination", "datasetSettings", "container");
  const database = pick(content, "properties", "destination", "connectionSettings", "typeProperties", "database");
  return typeof table === "string" && typeof container === "string" && typeof database === "string"
    ? `${table} → ${database} / ${container}`
    : undefined;
};

export interface DefinitionPart {
  path: string;
  content: string;
}

const decodeBase64 = (payload: string): string =>
  new TextDecoder().decode(Uint8Array.from(atob(payload), (char) => char.charCodeAt(0)));

const prettyJson = (text: string): string => {
  try {
    return JSON.stringify(JSON.parse(text), undefined, 2);
  } catch {
    return text;
  }
};

export const getCopyJobDefinition = async (
  token: string,
  workspaceId: string,
  copyJobId: string,
  signal: AbortSignal,
): Promise<DefinitionPart[]> => {
  const { status, body } = await request(
    getFabricEndpoints().api,
    token,
    `/workspaces/${guid(workspaceId)}/copyJobs/${guid(copyJobId)}/getDefinition`,
    signal,
    { method: "POST" },
  );
  // A 202 needs the Location header to finish, which Fabric doesn't expose to browsers.
  if (status === 202) {
    throw new DefinitionPendingError(t("reverseEtl.checks.definitionPending"));
  }
  const parts = isRecord(body) && isRecord(body.definition) ? body.definition.parts : undefined;
  if (!Array.isArray(parts)) {
    throw new Error(t("reverseEtl.invalidResponse"));
  }
  return parts.filter(isRecord).map((part) => {
    const path = stringField(part, "path");
    const payload = stringField(part, "payload");
    if (!path || payload === undefined) {
      throw new Error(t("reverseEtl.invalidResponse"));
    }
    return { path, content: prettyJson(decodeBase64(payload)) };
  });
};

export const updateCopyJobDefinition = async (
  token: string,
  workspaceId: string,
  copyJobId: string,
  content: Record<string, unknown>,
  signal: AbortSignal,
): Promise<number> =>
  (
    await request(
      getFabricEndpoints().api,
      token,
      `/workspaces/${guid(workspaceId)}/copyJobs/${guid(copyJobId)}/updateDefinition`,
      signal,
      { method: "POST", body: { definition: definitionPayload(content) } },
    )
  ).status;

const itemPath = (workspaceId: string, itemId: string) => `/workspaces/${guid(workspaceId)}/items/${guid(itemId)}`;

export const runCopyJob = async (
  token: string,
  workspaceId: string,
  copyJobId: string,
  signal: AbortSignal,
): Promise<number> =>
  (
    await request(
      getFabricEndpoints().api,
      token,
      `${itemPath(workspaceId, copyJobId)}/jobs/Execute/instances`,
      signal,
      {
        method: "POST",
      },
    )
  ).status;

export const listJobInstances = async (
  token: string,
  workspaceId: string,
  copyJobId: string,
  signal: AbortSignal,
): Promise<JobInstance[]> =>
  (
    await listAll(token, `${itemPath(workspaceId, copyJobId)}/jobs/instances`, signal, {
      cache: "no-store",
    })
  )
    .map((instance) => ({
      id: stringField(instance, "id") ?? "",
      status: stringField(instance, "status") ?? "",
      startTimeUtc: stringField(instance, "startTimeUtc"),
      endTimeUtc: stringField(instance, "endTimeUtc"),
      failureReason: isRecord(instance.failureReason) ? stringField(instance.failureReason, "message") : undefined,
    }))
    .filter((instance) => instance.id)
    .sort((a, b) => (b.startTimeUtc ?? "\uffff").localeCompare(a.startTimeUtc ?? "\uffff"));

export const cancelJobInstance = async (
  token: string,
  workspaceId: string,
  copyJobId: string,
  instanceId: string,
  signal: AbortSignal,
): Promise<number> =>
  (
    await request(
      getFabricEndpoints().api,
      token,
      `${itemPath(workspaceId, copyJobId)}/jobs/instances/${guid(instanceId)}/cancel`,
      signal,
      {
        method: "POST",
      },
    )
  ).status;

export const deleteCopyJob = async (
  token: string,
  workspaceId: string,
  copyJobId: string,
  signal: AbortSignal,
): Promise<void> => {
  await request(
    getFabricEndpoints().api,
    token,
    `/workspaces/${guid(workspaceId)}/copyJobs/${guid(copyJobId)}`,
    signal,
    {
      method: "DELETE",
    },
  );
};
