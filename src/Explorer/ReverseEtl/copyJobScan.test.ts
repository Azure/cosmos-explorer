import { FabricAuthenticationRequiredError, listFabricWorkspaces } from "Utils/FabricWorkspaces";
import {
  DefinitionPendingError,
  FabricApiError,
  getCopyJobDefinition,
  listConnections,
  listItems,
} from "Utils/ReverseEtlApi";
import { CopyJobRow, CopyJobScanEvent, findDuplicate, readWorkspaceCopyJobs, scanCopyJobs } from "./copyJobScan";

jest.mock("Utils/MsalUtils", () => ({ getMsalInstance: jest.fn() }));
jest.mock("Utils/FabricWorkspaces", () => ({
  ...jest.requireActual("Utils/FabricWorkspaces"),
  listFabricWorkspaces: jest.fn(),
}));
jest.mock("Utils/ReverseEtlApi", () => ({
  ...jest.requireActual("Utils/ReverseEtlApi"),
  getCopyJobDefinition: jest.fn(),
  listConnections: jest.fn(),
  listItems: jest.fn(),
}));

const target = {
  accountId: "account",
  documentEndpoint: "https://acct.documents.azure.com/",
  databaseId: "db",
  containerId: "orders",
};
const workspace = { id: "ws", displayName: "Workspace" };
const job = (id: string) => ({ id, displayName: id, type: "CopyJob" });
const connection = { id: "a1", displayName: "Account", type: "CosmosDB", path: target.documentEndpoint };
const signal = new AbortController().signal;
const definition = (id?: string, container = "orders", database = "db", type = "COSMOSDB", workspaceId = "WS") => [
  { path: ".platform", content: "{}" },
  {
    path: "copyjob-content.json",
    content: JSON.stringify({
      properties: {
        source: { connectionSettings: { typeProperties: { workspaceId, artifactId: "SOURCE" } } },
        destination: {
          connectionSettings: { type, typeProperties: { database }, externalReferences: { connection: id } },
        },
      },
      activities: ["elsewhere", container, container].map((name, index) => ({
        properties: {
          source: { datasetSettings: { table: `table${index}` } },
          destination: { datasetSettings: { container: name } },
        },
      })),
    }),
  },
];

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(listFabricWorkspaces).mockResolvedValue([workspace]);
  jest.mocked(listConnections).mockResolvedValue([connection]);
});

it("reads every copy job in the workspace and keeps jobs whose definitions are unreadable", async () => {
  const jobs = ["forbidden", "missing part", "invalid JSON", "readable"].map(job);
  jest.mocked(listItems).mockResolvedValue([{ id: "lake", displayName: "Lake", type: "Lakehouse" }, ...jobs]);
  jest
    .mocked(getCopyJobDefinition)
    .mockRejectedValueOnce(new FabricApiError("Forbidden", 403))
    .mockResolvedValueOnce([{ path: ".platform", content: "{}" }])
    .mockResolvedValueOnce([{ path: "copyjob-content.json", content: "{" }])
    .mockResolvedValueOnce(definition("A1"));
  await expect(readWorkspaceCopyJobs("token", workspace.id, signal)).resolves.toEqual([
    ...jobs.slice(0, 3).map((job) => ({ job, summary: undefined })),
    { job: jobs[3], summary: expect.objectContaining({ destinationConnectionId: "A1" }) },
  ]);
  expect(getCopyJobDefinition).toHaveBeenCalledTimes(jobs.length);
});

it("reports confirmed and unconfirmed destinations, using the first matching activity", async () => {
  const jobs = ["match", "other account", "hidden", "other container", "other db", "other type", "missing"].map(job);
  const sourceItem = { id: "source", displayName: "Sales", type: "Lakehouse" };
  jest.mocked(listItems).mockResolvedValue([sourceItem, ...jobs]);
  const otherAccount = { ...connection, id: "b2", path: "other.documents.azure.com" };
  jest.mocked(listConnections).mockResolvedValue([connection, otherAccount]);
  jest
    .mocked(getCopyJobDefinition)
    .mockResolvedValueOnce(definition("A1"))
    .mockResolvedValueOnce(definition("B2"))
    .mockResolvedValueOnce(definition("C3", "orders", "db", "COSMOSDB", "other-workspace"))
    .mockResolvedValueOnce(definition("A1", "Orders"))
    .mockResolvedValueOnce(definition("A1", "orders", "DB"))
    .mockResolvedValueOnce(definition("A1", "orders", "db", "Warehouse"))
    .mockResolvedValueOnce(definition());

  const events: CopyJobScanEvent[] = [];
  await scanCopyJobs("token", target, (event) => events.push(event), signal);

  expect(events).toEqual([
    { kind: "progress", scanned: 0, total: 1 },
    {
      kind: "match",
      row: {
        workspace,
        job: jobs[0],
        sourceItem,
        activity: { table: "table1", containerId: "orders" },
        summary: expect.objectContaining({ destinationConnectionId: "A1" }),
        connection,
      },
    },
    {
      kind: "unconfirmed",
      row: {
        workspace,
        job: jobs[2],
        sourceItem: undefined,
        activity: { table: "table1", containerId: "orders" },
        summary: expect.objectContaining({ destinationConnectionId: "C3" }),
        connection: undefined,
      },
    },
    { kind: "progress", scanned: 1, total: 1 },
  ]);
  expect(jest.mocked(getCopyJobDefinition).mock.calls.map(([, , id]) => id)).toEqual(jobs.map(({ id }) => id));
  expect(listFabricWorkspaces).toHaveBeenCalledWith("token", signal);
});

it("continues after unreadable jobs and workspace failures, counting each completed workspace", async () => {
  const inaccessible = { ...workspace, id: "inaccessible" };
  const error = new FabricApiError("Forbidden", 403);
  const jobs = ["pending", "forbidden", "missing part", "invalid JSON"].map(job);
  jest.mocked(listFabricWorkspaces).mockResolvedValue([inaccessible, workspace]);
  jest.mocked(listItems).mockRejectedValueOnce(error).mockResolvedValueOnce(jobs);
  jest
    .mocked(getCopyJobDefinition)
    .mockRejectedValueOnce(new DefinitionPendingError())
    .mockRejectedValueOnce(error)
    .mockResolvedValueOnce([{ path: ".platform", content: "{}" }])
    .mockResolvedValueOnce([{ path: "copyjob-content.json", content: "{" }]);

  const events: CopyJobScanEvent[] = [];
  await scanCopyJobs("token", target, (event) => events.push(event), signal, 1);
  expect(events).toEqual([
    { kind: "progress", scanned: 0, total: 2 },
    { kind: "workspaceFailed", workspace: inaccessible, error },
    { kind: "progress", scanned: 1, total: 2 },
    ...jobs.map((job) => ({ kind: "unreadable", workspace, job })),
    { kind: "progress", scanned: 2, total: 2 },
  ]);
});

it("rejects initial discovery failures before reporting progress", async () => {
  const error = new FabricApiError("Forbidden", 403);
  jest.mocked(listConnections).mockRejectedValue(error);
  const emit = jest.fn();
  await expect(scanCopyJobs("token", target, emit, signal)).rejects.toBe(error);
  expect(emit).not.toHaveBeenCalled();
  expect(listItems).not.toHaveBeenCalled();
});

it("stops every worker on an authentication error", async () => {
  const error = new FabricAuthenticationRequiredError();
  const workspaces = [workspace, { ...workspace, id: "second" }, { ...workspace, id: "queued" }];
  jest.mocked(listFabricWorkspaces).mockResolvedValue(workspaces);
  jest
    .mocked(listItems)
    .mockResolvedValueOnce([job("first")])
    .mockImplementationOnce(
      (_token, _id, signal) =>
        new Promise((resolve) => signal.addEventListener("abort", () => resolve([job("second")]))),
    );
  jest.mocked(getCopyJobDefinition).mockRejectedValue(error);
  const events: CopyJobScanEvent[] = [];
  await expect(scanCopyJobs("token", target, (event) => events.push(event), signal, 2)).rejects.toBe(error);
  expect(listItems).toHaveBeenCalledTimes(2);
  expect(getCopyJobDefinition).toHaveBeenCalledTimes(1);
  expect(events).toEqual([{ kind: "progress", scanned: 0, total: 3 }]);
});

it("rejects without reporting results or starting another job after an abort", async () => {
  const controller = new AbortController();
  jest.mocked(listItems).mockResolvedValue([job("in flight"), job("queued")]);
  jest.mocked(getCopyJobDefinition).mockImplementation(async () => {
    controller.abort();
    return definition("A1");
  });
  const events: CopyJobScanEvent[] = [];
  await expect(scanCopyJobs("token", target, (event) => events.push(event), controller.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(getCopyJobDefinition).toHaveBeenCalledTimes(1);
  expect(events).toEqual([{ kind: "progress", scanned: 0, total: 1 }]);
});

it("scans every workspace within the concurrency cap and lists connections once", async () => {
  const workspaces = Array.from({ length: 7 }, (_, i) => ({ ...workspace, id: String(i) }));
  let active = 0;
  let peak = 0;
  jest.mocked(listFabricWorkspaces).mockResolvedValue(workspaces);
  jest.mocked(listItems).mockImplementation(async () => {
    peak = Math.max(peak, ++active);
    return [job("job")];
  });
  jest.mocked(getCopyJobDefinition).mockImplementation(async () => {
    active--;
    return [];
  });
  await scanCopyJobs("token", target, jest.fn(), signal, 2);
  expect(peak).toBe(2);
  expect(jest.mocked(listItems).mock.calls.map(([, id]) => id)).toEqual(workspaces.map(({ id }) => id));
  expect(listConnections).toHaveBeenCalledTimes(1);
});

it("scans only the selected workspace, matching its ID case-insensitively", async () => {
  jest.mocked(listFabricWorkspaces).mockResolvedValue([{ ...workspace, id: "other" }, workspace]);
  jest.mocked(listItems).mockResolvedValue([]);
  const emit = jest.fn();
  await scanCopyJobs("token", target, emit, signal, undefined, "WS");
  expect(listItems).toHaveBeenCalledTimes(1);
  expect(listItems).toHaveBeenCalledWith("token", workspace.id, expect.anything());
  expect(emit).toHaveBeenLastCalledWith({ kind: "progress", scanned: 1, total: 1 });
});

it("finds the first duplicate using case-insensitive source IDs and exact table and schema", () => {
  const row: CopyJobRow = {
    workspace,
    job: job("job"),
    connection,
    summary: { sourceWorkspaceId: "ab", sourceItemId: "cd", destinationContainers: [], activities: [] },
    activity: { table: "orders", containerId: "orders" },
  };
  const qualified = { ...row, activity: { ...row.activity, schema: "dbo" } };
  const rows = [qualified, row, { ...row, job: job("later") }];
  const source = { workspaceId: "AB", itemId: "CD", table: "orders" };
  expect(findDuplicate(rows, source)).toBe(row);
  expect(findDuplicate(rows, { ...source, schema: "" })).toBe(row);
  expect(findDuplicate(rows, { ...source, schema: "dbo" })).toBe(qualified);
  expect(findDuplicate(rows, { ...source, schema: "DBO" })).toBeUndefined();
  expect(findDuplicate(rows, { ...source, table: "Orders" })).toBeUndefined();
  expect(findDuplicate(rows, { ...source, itemId: "other" })).toBeUndefined();
  expect(findDuplicate(rows, { ...source, workspaceId: "other" })).toBeUndefined();
});
