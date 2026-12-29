import { t } from "Localization/t";
import * as api from "Utils/ReverseEtlApi";
import { getContainerAccess, grantContainerWriteAccess } from "Utils/ReverseEtlCosmosAccess";
import {
  CopyJobNameInUseError,
  CreateCopyJobInput,
  OperationState,
  OperationStatus,
  runCreateCopyJob,
} from "./createCopyJobFlow";

jest.mock("Utils/MsalUtils", () => ({ getMsalInstance: jest.fn() }));
jest.mock("Utils/ReverseEtlApi", () => ({
  ...jest.requireActual("Utils/ReverseEtlApi"),
  getWorkspaceIdentity: jest.fn(),
  provisionWorkspaceIdentity: jest.fn(),
  listConnections: jest.fn(),
  createCosmosConnection: jest.fn(),
  getWarehouseEndpoint: jest.fn(),
  listItems: jest.fn(),
  getCopyJobDefinition: jest.fn(),
  createCopyJob: jest.fn(),
  listJobInstances: jest.fn(),
  runCopyJob: jest.fn(),
}));
jest.mock("Utils/ReverseEtlCosmosAccess", () => ({
  getContainerAccess: jest.fn(),
  grantContainerWriteAccess: jest.fn(),
}));

const input: CreateCopyJobInput = {
  target: {
    accountId: "/subscriptions/sub/resourceGroups/rg/providers/Microsoft.DocumentDB/databaseAccounts/acct",
    documentEndpoint: "https://acct.documents.azure.com:443/",
    databaseId: "analytics",
    containerId: "orders",
  },
  accountName: "acct",
  workspace: { id: "11111111-1111-1111-1111-111111111111", displayName: "Finance" },
  sourceItem: { id: "aaaaaaaa-2222-2222-2222-222222222222", type: "Lakehouse" },
  table: { schema: "", name: "Sales" },
  displayName: "Import sales",
  description: "Sales from Finance",
  runAfterCreation: true,
};
const identity = { applicationId: "application", servicePrincipalId: "principal" };
const connection = {
  id: "33333333-3333-3333-3333-333333333333",
  displayName: "Cosmos DB acct · Finance",
  type: "CosmosDB",
  path: input.target.documentEndpoint,
  credentialType: "WorkspaceIdentity",
};
const job = { id: "bbbbbbbb-4444-4444-4444-444444444444", type: "CopyJob", displayName: input.displayName };
const jobDefinition = (containerId = input.target.containerId) => [
  {
    path: "copyjob-content.json",
    content: JSON.stringify(
      api.buildCopyJobContent({
        workspaceId: input.workspace.id,
        source: { type: "Lakehouse", id: input.sourceItem.id.toUpperCase() },
        table: input.table,
        cosmosConnectionId: connection.id,
        databaseId: input.target.databaseId,
        containerId,
      }),
    ),
  },
];

const ids = ["identity", "access", "connection", "copyJob", "run"] as const;
const expectedStatuses = (...states: OperationState[]) => [
  ...ids.map((id) => ({ id, state: "pending" })),
  ...states.flatMap((state, index) => [
    { id: ids[index], state: "running" },
    { id: ids[index], state },
  ]),
];
let statuses: OperationStatus[];
let controller: AbortController;
const onCopyJobId = jest.fn();
const token = jest.fn<Promise<string>, []>();
const run = (overrides: Partial<CreateCopyJobInput> = {}) =>
  runCreateCopyJob(
    token,
    { ...input, ...overrides },
    (status) => statuses.push(status),
    onCopyJobId,
    controller.signal,
  );

beforeEach(() => {
  jest.clearAllMocks();
  statuses = [];
  controller = new AbortController();
  token.mockImplementation(async () => `token-${token.mock.calls.length}`);
  jest.mocked(api.getWorkspaceIdentity).mockResolvedValue(undefined);
  jest.mocked(api.provisionWorkspaceIdentity).mockResolvedValue({ identity, created: true });
  jest.mocked(getContainerAccess).mockResolvedValue({ canWrite: false, roles: [] });
  jest.mocked(api.listConnections).mockResolvedValue([]);
  jest.mocked(api.createCosmosConnection).mockResolvedValue(connection.id);
  jest.mocked(api.listItems).mockResolvedValue([]);
  jest.mocked(api.getCopyJobDefinition).mockResolvedValue(jobDefinition());
  jest.mocked(api.createCopyJob).mockResolvedValue(job.id);
  jest.mocked(api.listJobInstances).mockResolvedValue([]);
});

it("reconciles all five operations in order and creates the job with its definition and description", async () => {
  const { signal } = controller;
  const endpoint = "warehouse.example.com";
  jest.mocked(api.getWarehouseEndpoint).mockResolvedValue(endpoint);
  jest.mocked(api.listConnections).mockResolvedValue([
    { ...connection, path: "https://other.documents.azure.com/" },
    { ...connection, credentialType: "OAuth2" },
    { ...connection, displayName: "Someone else's connection" },
  ]);
  const sourceItem = { type: "Warehouse" as const, id: input.sourceItem.id };
  await expect(run({ sourceItem })).resolves.toEqual({ copyJobId: job.id, runStarted: true });

  expect(statuses).toEqual(expectedStatuses("done", "done", "done", "done", "done"));
  expect(token).toHaveBeenCalledTimes(5);
  expect(api.provisionWorkspaceIdentity).toHaveBeenCalledWith("token-1", input.workspace.id, signal);
  expect(grantContainerWriteAccess).toHaveBeenCalledWith(
    input.target.accountId,
    "principal",
    "analytics",
    "orders",
    signal,
  );
  expect(api.createCosmosConnection).toHaveBeenCalledWith(
    "token-3",
    connection.displayName,
    input.target.documentEndpoint,
    "WorkspaceIdentity",
    signal,
  );
  expect(api.getWarehouseEndpoint).toHaveBeenCalledWith("token-4", input.workspace.id, sourceItem.id, signal);
  expect(api.createCopyJob).toHaveBeenCalledWith("token-4", input.workspace.id, input.displayName, signal, {
    content: api.buildCopyJobContent({
      workspaceId: input.workspace.id,
      source: { ...sourceItem, endpoint },
      table: input.table,
      cosmosConnectionId: connection.id,
      databaseId: input.target.databaseId,
      containerId: input.target.containerId,
    }),
    description: input.description,
  });
  expect(onCopyJobId).toHaveBeenCalledWith(job.id);
  expect(api.runCopyJob).toHaveBeenCalledWith("token-5", input.workspace.id, job.id, signal);
});

it("adopts completed work by name when a draft ID is stale, and never starts a second run", async () => {
  jest.mocked(api.getWorkspaceIdentity).mockResolvedValue(identity);
  jest.mocked(getContainerAccess).mockResolvedValue({ canWrite: true, roles: ["Contributor"] });
  jest.mocked(api.listConnections).mockResolvedValue([connection]);
  jest.mocked(api.listItems).mockResolvedValue([job]);
  jest.mocked(api.listJobInstances).mockResolvedValue([{ id: "previous", status: "Failed" }]);
  await expect(run({ copyJobId: "stale" })).resolves.toEqual({ copyJobId: job.id, runStarted: false });

  expect(statuses).toEqual(expectedStatuses("alreadyDone", "alreadyDone", "alreadyDone", "alreadyDone", "alreadyDone"));
  expect(onCopyJobId).toHaveBeenCalledWith(job.id);
  expect(api.provisionWorkspaceIdentity).not.toHaveBeenCalled();
  expect(grantContainerWriteAccess).not.toHaveBeenCalled();
  expect(api.createCosmosConnection).not.toHaveBeenCalled();
  expect(api.createCopyJob).not.toHaveBeenCalled();
  expect(api.runCopyJob).not.toHaveBeenCalled();
});

it("stops at a connection failure without starting subsequent operations", async () => {
  const error = new Error("Connection name rejected");
  jest.mocked(api.createCosmosConnection).mockRejectedValueOnce(error);
  await expect(run()).rejects.toBe(error);
  expect(statuses).toEqual([
    ...expectedStatuses("done", "done"),
    { id: "connection", state: "running" },
    { id: "connection", state: "failed", error },
  ]);
  expect(api.listItems).not.toHaveBeenCalled();
  expect(api.listJobInstances).not.toHaveBeenCalled();
});

const jwt = (claims: Record<string, unknown>) =>
  `header.${btoa(JSON.stringify(claims)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}.signature`;

it("names a new connection after the signed-in user, since teammates' connections aren't visible", async () => {
  token.mockResolvedValue(jwt({ upn: "ana@contoso.com" }));
  jest.mocked(api.listConnections).mockResolvedValue([{ ...connection, path: "https://other.documents.azure.com/" }]);
  await run();
  expect(api.createCosmosConnection).toHaveBeenCalledWith(
    expect.any(String),
    "Cosmos DB acct · Finance · ana@contoso.com",
    input.target.documentEndpoint,
    "WorkspaceIdentity",
    controller.signal,
  );
});

it("reuses a teammate's connection that was shared with the user, preferring the user's own", async () => {
  token.mockResolvedValue(jwt({ preferred_username: "ana@contoso.com" }));
  const shared = {
    ...connection,
    id: "66666666-6666-6666-6666-666666666666",
    displayName: "Cosmos DB acct · Finance · bo@contoso.com",
  };
  const own = {
    ...connection,
    id: "77777777-7777-7777-7777-777777777777",
    displayName: "Cosmos DB acct · Finance · ana@contoso.com",
  };
  jest.mocked(api.listConnections).mockResolvedValue([shared, own]);
  await run();
  expect(api.createCosmosConnection).not.toHaveBeenCalled();
  expect(JSON.stringify(jest.mocked(api.createCopyJob).mock.calls[0][4]?.content)).toContain(own.id);

  jest.clearAllMocks();
  jest.mocked(api.listConnections).mockResolvedValue([shared]);
  await run();
  expect(api.createCosmosConnection).not.toHaveBeenCalled();
  expect(JSON.stringify(jest.mocked(api.createCopyJob).mock.calls[0][4]?.content)).toContain(shared.id);
});

it("rejects a name already used by a job with a different destination", async () => {
  jest.mocked(api.listItems).mockResolvedValue([job]);
  jest.mocked(api.getCopyJobDefinition).mockResolvedValue(jobDefinition("other"));
  await expect(run()).rejects.toBeInstanceOf(CopyJobNameInUseError);
  expect(statuses[statuses.length - 1]).toEqual({
    id: "copyJob",
    state: "failed",
    error: expect.objectContaining({ name: "CopyJobNameInUseError", message: input.displayName }),
  });
  expect(api.createCopyJob).not.toHaveBeenCalled();
  expect(onCopyJobId).not.toHaveBeenCalled();
});

it("rejects a same-named job targeting the same container through a different connection", async () => {
  jest.mocked(api.listConnections).mockResolvedValue([{ ...connection, id: "55555555-5555-5555-5555-555555555555" }]);
  jest.mocked(api.listItems).mockResolvedValue([job]);
  await expect(run()).rejects.toBeInstanceOf(CopyJobNameInUseError);
  expect(api.createCopyJob).not.toHaveBeenCalled();
});

it("skips the run when not requested", async () => {
  await expect(run({ runAfterCreation: false })).resolves.toEqual({ copyJobId: job.id, runStarted: false });
  expect(statuses).toEqual(expectedStatuses("done", "done", "done", "done", "skipped"));
  expect(api.listJobInstances).not.toHaveBeenCalled();
  expect(api.runCopyJob).not.toHaveBeenCalled();
});

it("prefers the draft ID over a name match after the original job was renamed", async () => {
  jest.mocked(api.listItems).mockResolvedValue([
    { ...job, id: "different-copy-job" },
    { ...job, displayName: "Renamed" },
  ]);
  await expect(run({ copyJobId: job.id.toUpperCase() })).resolves.toEqual({ copyJobId: job.id, runStarted: true });
  expect(onCopyJobId).toHaveBeenCalledWith(job.id);
  expect(api.getCopyJobDefinition).toHaveBeenCalledWith("token-4", input.workspace.id, job.id, controller.signal);
  expect(api.createCopyJob).not.toHaveBeenCalled();
});

it("stops when Fabric has not confirmed the provisioned identity", async () => {
  jest.mocked(api.provisionWorkspaceIdentity).mockResolvedValueOnce({ created: true });
  await expect(run()).rejects.toThrow(t("reverseEtl.checks.workspaceIdentityPending", { workspace: "Finance" }));
  expect(getContainerAccess).not.toHaveBeenCalled();
});

it("does not save a job ID or start a run when Fabric has not confirmed creation", async () => {
  jest.mocked(api.createCopyJob).mockResolvedValueOnce(undefined);
  await expect(run()).rejects.toThrow(t("reverseEtl.checks.createCopyJobPending"));
  expect(onCopyJobId).not.toHaveBeenCalled();
  expect(api.listJobInstances).not.toHaveBeenCalled();
});

it("rejects with the abort reason and emits nothing after the signal aborts", async () => {
  const reason = new Error("Pane closed");
  jest.mocked(api.listConnections).mockImplementationOnce(async () => {
    controller.abort(reason);
    throw new Error("Interrupted request");
  });
  await expect(run()).rejects.toBe(reason);
  expect(statuses).toEqual([...expectedStatuses("done", "done"), { id: "connection", state: "running" }]);
  expect(api.createCosmosConnection).not.toHaveBeenCalled();
});
