import "@testing-library/jest-dom";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { updateUserContext, userContext } from "UserContext";
import { acquireToken, FabricAuthenticationRequiredError, listFabricWorkspaces } from "Utils/FabricWorkspaces";
import * as api from "Utils/ReverseEtlApi";
import * as access from "Utils/ReverseEtlCosmosAccess";
import React from "react";
import { ReverseEtlApiChecks } from "./ReverseEtlApiChecks";

jest.mock("Common/Logger", () => ({ logError: jest.fn() }));
jest.mock("Utils/MsalUtils", () => ({ getMsalInstance: jest.fn() }));
jest.mock("Utils/FabricWorkspaces", () => ({
  ...jest.requireActual("Utils/FabricWorkspaces"),
  acquireToken: jest.fn(),
  listFabricWorkspaces: jest.fn(),
}));
jest.mock("Utils/ReverseEtlApi", () => ({
  ...jest.requireActual("Utils/ReverseEtlApi"),
  listItems: jest.fn(),
  listLakehouseTables: jest.fn(),
  listOneLakeTables: jest.fn(),
  getOneLakeColumns: jest.fn(),
  getCosmosConnectionType: jest.fn(),
  listConnections: jest.fn(),
  createCosmosConnection: jest.fn(),
  deleteConnection: jest.fn(),
  createCopyJob: jest.fn(),
  updateCopyJobDefinition: jest.fn(),
  getCopyJobDefinition: jest.fn(),
  hasWorkspaceIdentity: jest.fn(),
  getWorkspaceIdentity: jest.fn(),
  provisionWorkspaceIdentity: jest.fn(),
  deprovisionWorkspaceIdentity: jest.fn(),
  getWarehouseEndpoint: jest.fn(),
  runCopyJob: jest.fn(),
  listJobInstances: jest.fn(),
  cancelJobInstance: jest.fn(),
  deleteCopyJob: jest.fn(),
}));
jest.mock("Utils/ReverseEtlCosmosAccess", () => ({
  getContainerAccess: jest.fn(),
  grantContainerWriteAccess: jest.fn(),
  removeAllAccess: jest.fn(),
}));

const workspace = { id: "11111111-1111-1111-1111-111111111111", displayName: "Analytics" };

// Several of these tests click through multi-step flows, which takes over 5 s in jsdom here.
jest.setTimeout(30_000);
const lakehouse = { id: "22222222-2222-2222-2222-222222222222", displayName: "Sales", type: "Lakehouse" };
const warehouse = { id: "33333333-3333-3333-3333-333333333333", displayName: "Finance", type: "Warehouse" };
const originalContext = { ...userContext };
const destinationProps = { databaseId: "db1", containerId: "orders" };

const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const rowOf = (name: string) => button(name).closest("div")?.parentElement as HTMLElement;
const succeeded = async (name: string, info: string | RegExp) =>
  expect(await within(rowOf(name)).findByRole("status")).toHaveTextContent(info);
const choose = async (label: string, option: string) => {
  fireEvent.click(screen.getByRole("combobox", { name: label }));
  fireEvent.click(await screen.findByRole("option", { name: option }));
};

const selectWorkspaceAndSource = async () => {
  click("List workspaces");
  await succeeded("List workspaces", "1 workspaces");
  await choose("Workspace", "Analytics");
  click("List items");
  await succeeded("List items", "1 lakehouses, 1 warehouses, 0 copy jobs");
  await choose("Lakehouse or warehouse", "Sales (Lakehouse)");
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(acquireToken).mockImplementation(async (resource) => `${resource}-token`);
  jest.mocked(listFabricWorkspaces).mockResolvedValue([workspace]);
  jest
    .mocked(api.listItems)
    .mockResolvedValue([lakehouse, warehouse, { id: "x", displayName: "Report", type: "Report" }]);
});

afterEach(() => {
  updateUserContext(originalContext);
});

it("starts with only the checks that need no selection enabled", () => {
  render(<ReverseEtlApiChecks isOpen {...destinationProps} />);
  expect(screen.getByText(/Run the checks from top to bottom/)).toBeVisible();
  expect(screen.getByText(/Create checks make real items named "Reverse ETL test …"/)).toBeVisible();
  for (const name of [
    "List workspaces",
    "Get Cosmos DB connection type",
    "List connections",
    "Create test connection",
  ]) {
    expect(button(name)).toBeEnabled();
  }
  for (const name of ["List items", "List tables", "Get column data types", "Create test copy job", "Run now"]) {
    expect(button(name)).toBeDisabled();
  }
  expect(screen.getAllByText("Workspace.Read.All")).toHaveLength(2);
});

it("marks which controls create and run a copy job and which are only checks", async () => {
  render(<ReverseEtlApiChecks isOpen {...destinationProps} />);
  expect(screen.getByText(/Check only: exercises an API the copy doesn't use/)).toBeVisible();
  const purposes: [string, string][] = [
    ["List workspaces", "Copy step"],
    ["List items", "Copy step"],
    ["List lakehouse tables (Fabric API)", "Copy step (either)"],
    ["List tables", "Copy step (either)"],
    ["Get column data types", "Check only"],
    ["Get Cosmos DB connection type", "Check only"],
    ["List connections", "Copy step"],
    ["Create test connection", "Optional"],
    ["Create test copy job", "Copy step"],
    ["Update copy job definition", "Copy step"],
    ["Run now", "Copy step"],
    ["Get run status", "Optional"],
    ["Delete test copy job", "Check only"],
    ["Get copy job definition", "Check only"],
  ];
  for (const [name, purpose] of purposes) {
    expect(within(button(name).parentElement as HTMLElement).getByText(purpose, { exact: true })).toBeVisible();
  }

  click("List workspaces");
  await succeeded("List workspaces", "1 workspaces");
  expect(screen.getByRole("combobox", { name: "Workspace" })).toBeInTheDocument();
  const workspaceLabel = screen.getByText("Workspace", { selector: "label" });
  expect(within(workspaceLabel.parentElement as HTMLElement).getByText("Copy step", { exact: true })).toBeVisible();
});

it("walks from workspace to column data types using the Storage token for OneLake", async () => {
  jest.mocked(api.listOneLakeTables).mockResolvedValue({ schemas: 1, tables: [{ schema: "dbo", name: "orders" }] });
  jest.mocked(api.getOneLakeColumns).mockResolvedValue([
    { name: "id", type: "string", nullable: false },
    { name: "amount", type: "decimal(10,2)", nullable: true },
  ]);
  jest.mocked(api.listLakehouseTables).mockResolvedValue(["orders"]);
  render(<ReverseEtlApiChecks isOpen {...destinationProps} />);

  await selectWorkspaceAndSource();
  expect(api.listItems).toHaveBeenCalledWith("fabric-token", workspace.id, expect.any(AbortSignal));
  click("List lakehouse tables (Fabric API)");
  await succeeded("List lakehouse tables (Fabric API)", "1 tables");

  click("List tables");
  await succeeded("List tables", "1 tables in 1 schemas");
  expect(api.listOneLakeTables).toHaveBeenCalledWith(
    "storage-token",
    workspace.id,
    lakehouse.id,
    expect.any(AbortSignal),
  );
  await choose("Table", "dbo.orders");
  click("Get column data types");
  await succeeded("Get column data types", "2 columns with data types");

  const columns = screen.getByRole("list", { name: "Columns" });
  expect(columns).toHaveTextContent("id: string");
  expect(columns).toHaveTextContent("amount: decimal(10,2) · nullable");
}, 120_000);

it("enables the Fabric lakehouse table check only for lakehouses", async () => {
  render(<ReverseEtlApiChecks isOpen {...destinationProps} />);
  await selectWorkspaceAndSource();
  expect(button("List lakehouse tables (Fabric API)")).toBeEnabled();
  expect(screen.getByText(/pick a lakehouse table \(from either table check\) or type its name/)).toBeInTheDocument();
  await choose("Lakehouse or warehouse", "Finance (Warehouse)");
  expect(button("List lakehouse tables (Fabric API)")).toBeDisabled();
  expect(screen.getByText(/type the warehouse table name, or pick it after List tables/)).toBeInTheDocument();
});

it("configures a warehouse source with its SQL endpoint and a warehouse connection", async () => {
  const endpoint = "abc.msit-datawarehouse.fabric.microsoft.com";
  const destination = {
    id: "55555555-5555-5555-5555-555555555555",
    displayName: "Mine",
    type: "CosmosDB",
    path: "https://acct.documents.azure.com:443/",
    credentialType: "OAuth2",
  };
  const warehouseConnection = {
    id: "88888888-8888-8888-8888-888888888888",
    displayName: "Warehouse languye",
    type: "Warehouse",
    credentialType: "OAuth2",
  };
  updateUserContext({
    databaseAccount: { ...userContext.databaseAccount, properties: { documentEndpoint: destination.path } },
  } as never);
  jest.mocked(api.listOneLakeTables).mockResolvedValue({ schemas: 1, tables: [{ schema: "dbo", name: "Medallion" }] });
  jest
    .mocked(api.listConnections)
    .mockResolvedValue([
      destination,
      warehouseConnection,
      { id: "77777777-7777-7777-7777-777777777777", displayName: "My lakehouse", type: "Lakehouse" },
    ]);
  jest.mocked(api.createCopyJob).mockResolvedValue("job-id");
  jest.mocked(api.getWarehouseEndpoint).mockResolvedValue(endpoint);
  jest.mocked(api.updateCopyJobDefinition).mockResolvedValue(200);
  const expected = api.buildCopyJobContent({
    workspaceId: workspace.id,
    source: { type: "Warehouse", id: warehouse.id, endpoint },
    table: { schema: "dbo", name: "Medallion" },
    sourceConnectionId: warehouseConnection.id,
    cosmosConnectionId: destination.id,
    databaseId: "db1",
    containerId: "orders",
  });
  jest
    .mocked(api.getCopyJobDefinition)
    .mockResolvedValue([{ path: "copyjob-content.json", content: JSON.stringify(expected) }]);
  render(<ReverseEtlApiChecks isOpen {...destinationProps} />);
  await selectWorkspaceAndSource();
  await choose("Lakehouse or warehouse", "Finance (Warehouse)");
  fireEvent.change(screen.getByLabelText("Or type the table name"), { target: { value: "Medallion" } });
  click("List connections");
  await succeeded("List connections", "3 connections: 1 Cosmos DB (1 for this account), 1 Lakehouse, 1 Warehouse");
  await choose("Cosmos DB connection (this account only)", "Mine (OAuth2)");
  fireEvent.click(screen.getByRole("combobox", { name: "Source connection (optional)" }));
  expect(screen.queryByRole("option", { name: "My lakehouse" })).not.toBeInTheDocument();
  fireEvent.click(await screen.findByRole("option", { name: "Warehouse languye (OAuth2)" }));
  click("Create test copy job");
  await succeeded("Create test copy job", "Created job-id");
  expect(
    within(rowOf("Update copy job definition")).getByText("CopyJob.ReadWrite.All, Warehouse.Read.All"),
  ).toBeVisible();

  click("Update copy job definition");
  await succeeded("Update copy job definition", "Stored (HTTP 200): Medallion → db1 / orders");
  expect(api.getWarehouseEndpoint).toHaveBeenCalledWith(
    "fabric-token",
    workspace.id,
    warehouse.id,
    expect.any(AbortSignal),
  );
  expect(jest.mocked(api.updateCopyJobDefinition).mock.calls[0][3]).toEqual(expected);
  expect(acquireToken).not.toHaveBeenCalledWith("storage");
  expect(button("Run now")).toBeEnabled();
}, 120_000);

it("shows the failure with its request ID, and offers authorization when interaction is needed", async () => {
  jest
    .mocked(api.listConnections)
    .mockRejectedValueOnce(new api.FabricApiError("HTTP 403 InsufficientScopes Missing scope", 403, "req-1"))
    .mockRejectedValueOnce(new FabricAuthenticationRequiredError());
  render(<ReverseEtlApiChecks isOpen {...destinationProps} />);

  click("List connections");
  const alert = await within(rowOf("List connections")).findByRole("alert");
  expect(alert).toHaveTextContent("HTTP 403 InsufficientScopes Missing scope · Request ID: req-1");
  expect(within(alert).queryByRole("button", { name: "Authorize" })).not.toBeInTheDocument();

  click("List connections");
  fireEvent.click(await within(rowOf("List connections")).findByRole("button", { name: "Authorize" }));
  await waitFor(() => expect(acquireToken).toHaveBeenCalledWith("fabric", true));
});

it("creates a Cosmos DB connection with the user's Entra ID by default, selects it, and deletes it", async () => {
  updateUserContext({
    databaseAccount: {
      ...userContext.databaseAccount,
      properties: { documentEndpoint: "https://acct.documents.azure.com:443/" },
    },
  } as never);
  jest.mocked(api.getCosmosConnectionType).mockResolvedValue({ type: "CosmosDB", credentialTypes: ["Key", "OAuth2"] });
  jest.mocked(api.createCosmosConnection).mockResolvedValue("connection-id");
  render(<ReverseEtlApiChecks isOpen {...destinationProps} />);

  click("Get Cosmos DB connection type");
  await succeeded("Get Cosmos DB connection type", "CosmosDB credentials: Key, OAuth2");

  const credential = screen.getByRole("combobox", { name: "Credential" });
  expect(credential).toHaveTextContent("Your account (Microsoft Entra ID)");
  fireEvent.click(credential);
  expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toEqual([
    "Your account (Microsoft Entra ID)",
    "Workspace identity",
  ]);
  fireEvent.click(credential);
  expect(within(rowOf("Create test connection")).getByText(/Fabric writes to Cosmos DB as you/)).toBeVisible();

  click("Create test connection");
  await succeeded("Create test connection", "Created connection-id");
  expect(api.createCosmosConnection).toHaveBeenCalledWith(
    "fabric-token",
    expect.stringMatching(/^Reverse ETL test /),
    "https://acct.documents.azure.com:443/",
    "OAuth2",
    expect.any(AbortSignal),
  );
  expect(button("Create test connection")).toBeDisabled();
  expect(screen.getByRole("combobox", { name: "Cosmos DB connection (this account only)" })).toHaveTextContent(
    /^Reverse ETL test .* \(OAuth2\)$/,
  );

  click("Delete test connection");
  await succeeded("Delete test connection", "Deleted");
  expect(api.deleteConnection).toHaveBeenCalledWith("fabric-token", "connection-id", expect.any(AbortSignal));
  expect(button("Delete test connection")).toBeDisabled();
  expect(screen.queryByRole("combobox", { name: "Cosmos DB connection (this account only)" })).not.toBeInTheDocument();
});

it("selects a newly created workspace identity connection as the destination", async () => {
  updateUserContext({
    databaseAccount: {
      ...userContext.databaseAccount,
      properties: { documentEndpoint: "https://acct.documents.azure.com:443/" },
    },
  } as never);
  jest.mocked(api.createCosmosConnection).mockResolvedValue("connection-id");
  render(<ReverseEtlApiChecks isOpen {...destinationProps} />);
  await choose("Credential", "Workspace identity");
  expect(within(rowOf("Create test connection")).getByText(/Workspace identity needs/)).toBeVisible();
  click("Create test connection");
  await succeeded("Create test connection", "Created connection-id");
  expect(jest.mocked(api.createCosmosConnection).mock.calls[0][3]).toBe("WorkspaceIdentity");
  expect(screen.getByRole("combobox", { name: "Cosmos DB connection (this account only)" })).toHaveTextContent(
    /^Reverse ETL test .* \(WorkspaceIdentity\)$/,
  );
  expect(screen.queryByText(/pick a Cosmos DB connection for this account/)).not.toBeInTheDocument();
});

it("creates a test copy job, configures it from the selections, runs, inspects, cancels and deletes it", async () => {
  const accountConnection = {
    id: "55555555-5555-5555-5555-555555555555",
    displayName: "This account",
    type: "CosmosDB",
    path: '{"host":"https://acct.documents.azure.com:443/"}',
    credentialType: "WorkspaceIdentity",
  };
  updateUserContext({
    databaseAccount: {
      ...userContext.databaseAccount,
      properties: { documentEndpoint: "https://acct.documents.azure.com:443/" },
    },
  } as never);
  jest.mocked(api.listLakehouseTables).mockResolvedValue(["orders"]);
  jest.mocked(api.listConnections).mockResolvedValue([
    accountConnection,
    {
      ...accountConnection,
      id: "66666666-6666-6666-6666-666666666666",
      displayName: "Other account",
      path: "x.documents.azure.com",
    },
    { id: "77777777-7777-7777-7777-777777777777", displayName: "My lakehouse", type: "Lakehouse" },
  ]);
  jest.mocked(api.createCopyJob).mockResolvedValue("job-id");
  jest.mocked(api.updateCopyJobDefinition).mockResolvedValue(200);
  jest.mocked(api.runCopyJob).mockResolvedValue(202);
  jest.mocked(api.listJobInstances).mockResolvedValue([
    { id: "run-2", status: "Failed", failureReason: "No source" },
    { id: "run-1", status: "Completed" },
  ]);
  jest.mocked(api.cancelJobInstance).mockResolvedValue(202);
  render(<ReverseEtlApiChecks isOpen {...destinationProps} />);
  await selectWorkspaceAndSource();
  expect(within(rowOf("Get column data types")).getByText("Pick or type a table first.")).toBeVisible();
  click("List lakehouse tables (Fabric API)");
  await succeeded("List lakehouse tables (Fabric API)", "1 tables");
  // The only table is selected automatically.
  expect(screen.getByRole("combobox", { name: "Table" })).toHaveTextContent("orders");
  jest.mocked(api.getOneLakeColumns).mockResolvedValue([{ name: "id", type: "string" }]);
  click("Get column data types");
  await succeeded("Get column data types", "1 columns with data types");
  expect(api.getOneLakeColumns).toHaveBeenCalledWith(
    "storage-token",
    workspace.id,
    lakehouse.id,
    { schema: "dbo", name: "orders" },
    expect.any(AbortSignal),
  );
  click("List connections");
  await succeeded("List connections", "3 connections: 2 Cosmos DB (1 for this account), 1 Lakehouse, 0 Warehouse");
  fireEvent.click(screen.getByRole("combobox", { name: "Cosmos DB connection (this account only)" }));
  expect(screen.queryByRole("option", { name: "Other account" })).not.toBeInTheDocument();
  fireEvent.click(await screen.findByRole("option", { name: "This account (WorkspaceIdentity)" }));
  expect(screen.getByRole("combobox", { name: "Source connection (optional)" })).toHaveTextContent(
    "None (reference the lakehouse or warehouse by ID)",
  );

  expect(button("Update copy job definition")).toBeDisabled();
  expect(screen.getByText("Can't configure the copy job yet: create a test copy job.")).toBeInTheDocument();
  click("Create test copy job");
  await succeeded("Create test copy job", "Created job-id");
  expect(button("Cancel latest run")).toBeDisabled();
  expect(button("Run now")).toBeDisabled();
  expect(screen.getByText(/Update the copy job definition first/)).toBeInTheDocument();
  expect(
    screen.getByText(/Batch upsert of orders from Sales into db1 \/ orders through This account/),
  ).toBeInTheDocument();
  const expected = api.buildCopyJobContent({
    workspaceId: workspace.id,
    source: { type: "Lakehouse", id: lakehouse.id },
    table: { schema: "", name: "orders" },
    cosmosConnectionId: accountConnection.id,
    databaseId: "db1",
    containerId: "orders",
  });
  jest
    .mocked(api.getCopyJobDefinition)
    .mockResolvedValueOnce([
      { path: "copyjob-content.json", content: '{"properties":{"jobMode":"Batch"},"activities":[]}' },
    ])
    .mockResolvedValueOnce([{ path: "copyjob-content.json", content: JSON.stringify(expected) }]);
  jest.mocked(api.hasWorkspaceIdentity).mockResolvedValueOnce(false).mockResolvedValue(true);
  click("Update copy job definition");
  expect(await within(rowOf("Update copy job definition")).findByRole("alert")).toHaveTextContent(
    "This account uses workspace identity, but workspace Analytics has none",
  );
  expect(api.updateCopyJobDefinition).not.toHaveBeenCalled();
  click("Update copy job definition");
  expect(await within(rowOf("Update copy job definition")).findByRole("alert")).toHaveTextContent(
    "Fabric accepted the update (HTTP 200), but the stored definition has no source table and destination container.",
  );
  click("Update copy job definition");
  await succeeded("Update copy job definition", "Stored (HTTP 200): orders → db1 / orders");
  const [, workspaceArg, jobArg, content] = jest.mocked(api.updateCopyJobDefinition).mock.calls[0];
  expect([workspaceArg, jobArg]).toEqual([workspace.id, "job-id"]);
  expect(content).toEqual(expected);
  expect(api.getCopyJobDefinition).toHaveBeenCalledWith(
    "fabric-token",
    workspace.id,
    "job-id",
    expect.any(AbortSignal),
  );

  click("Run now");
  await succeeded("Run now", "Accepted (HTTP 202)");
  jest.mocked(api.listJobInstances).mockResolvedValueOnce([{ id: "run-3", status: "NotStarted" }]);
  click("Get run status");
  await succeeded("Get run status", /^Latest run: NotStarted \(queued; .*\) · checked at /);
  click("Get run status");
  await succeeded("Get run status", "Latest run: Failed (No source)");
  click("Cancel latest run");
  await succeeded("Cancel latest run", "Accepted (HTTP 202)");
  expect(api.cancelJobInstance).toHaveBeenCalledWith(
    "fabric-token",
    workspace.id,
    "job-id",
    "run-2",
    expect.any(AbortSignal),
  );

  click("Delete test copy job");
  await succeeded("Delete test copy job", "Deleted");
  expect(api.deleteCopyJob).toHaveBeenCalledWith("fabric-token", workspace.id, "job-id", expect.any(AbortSignal));
  expect(button("Run now")).toBeDisabled();
  // This walks the whole flow (about 30 clicks), which jsdom runs slowly.
}, 120_000);

it("explains when a long-running copy job creation could not be confirmed", async () => {
  jest.mocked(api.createCopyJob).mockResolvedValue(undefined);
  render(<ReverseEtlApiChecks isOpen {...destinationProps} />);
  click("List workspaces");
  await succeeded("List workspaces", "1 workspaces");
  await choose("Workspace", "Analytics");
  click("Create test copy job");
  expect(await within(rowOf("Create test copy job")).findByRole("alert")).toHaveTextContent(
    "didn't appear in time. Run List items to find it.",
  );
});

it("shows the decoded definition of an existing copy job", async () => {
  const copyJob = { id: "44444444-4444-4444-4444-444444444444", displayName: "Lakehouse to Cosmos", type: "CopyJob" };
  jest.mocked(api.listItems).mockResolvedValue([lakehouse, copyJob]);
  jest.mocked(api.getCopyJobDefinition).mockResolvedValue([
    { path: "copyjob-content.json", content: '{\n  "properties": {\n    "jobMode": "Batch"\n  }\n}' },
    { path: ".platform", content: "{}" },
  ]);
  render(<ReverseEtlApiChecks isOpen {...destinationProps} />);
  click("List workspaces");
  await succeeded("List workspaces", "1 workspaces");
  await choose("Workspace", "Analytics");
  expect(button("Get copy job definition")).toBeDisabled();
  click("List items");
  await succeeded("List items", "1 copy jobs");

  await choose("Copy job to inspect", "Lakehouse to Cosmos");
  click("Get copy job definition");
  await succeeded("Get copy job definition", "2 parts: copyjob-content.json, .platform");
  expect(api.getCopyJobDefinition).toHaveBeenCalledWith(
    "fabric-token",
    workspace.id,
    copyJob.id,
    expect.any(AbortSignal),
  );
  expect(screen.getByLabelText("Definition part copyjob-content.json")).toHaveTextContent('"jobMode": "Batch"');
  expect(button("Copy copyjob-content.json")).toBeEnabled();
});

it("creates a workspace identity, checks its access to this container and grants write access when it's missing", async () => {
  const accountId = "/subscriptions/sub/resourceGroups/rg/providers/Microsoft.DocumentDB/databaseAccounts/acct";
  const principalId = "a8cc5349-5358-4f3b-9d41-1f8b59d707ae";
  updateUserContext({
    databaseAccount: {
      ...userContext.databaseAccount,
      id: accountId,
      properties: { documentEndpoint: "https://acct.documents.azure.com:443/" },
    },
  } as never);
  jest.mocked(api.getWorkspaceIdentity).mockResolvedValue({ applicationId: "app", servicePrincipalId: principalId });
  jest
    .mocked(access.getContainerAccess)
    .mockResolvedValueOnce({ canWrite: false, roles: ["Cosmos DB Built-in Data Reader"] })
    .mockResolvedValueOnce({ canWrite: true, roles: ["Cosmos DB Built-in Data Contributor"] });
  render(<ReverseEtlApiChecks isOpen {...destinationProps} />);
  expect(screen.queryByRole("button", { name: "Check workspace identity access" })).not.toBeInTheDocument();
  await choose("Credential", "Workspace identity");
  expect(button("Check workspace identity access")).toBeDisabled();
  expect(button("Create workspace identity")).toBeDisabled();
  expect(button("Grant write access")).toBeDisabled();

  click("List workspaces");
  await succeeded("List workspaces", "1 workspaces");
  await choose("Workspace", "Analytics");
  jest
    .mocked(api.provisionWorkspaceIdentity)
    .mockResolvedValue({ identity: { applicationId: "app-id", servicePrincipalId: principalId }, created: true });
  click("Create workspace identity");
  await succeeded("Create workspace identity", "Created the Analytics workspace identity (application ID app-id).");
  expect(button("Create workspace identity")).toBeDisabled();
  click("Check workspace identity access");
  expect(await within(rowOf("Check workspace identity access")).findByRole("alert")).toHaveTextContent(
    "The Analytics workspace identity can't write to db1 / orders. Roles that cover it: Cosmos DB Built-in Data Reader.",
  );
  expect(access.getContainerAccess).toHaveBeenCalledWith(
    accountId,
    principalId,
    "db1",
    "orders",
    expect.any(AbortSignal),
  );

  click("Grant write access");
  await succeeded("Grant write access", /Granted Cosmos DB Built-in Data Contributor on db1 \/ orders/);
  expect(access.grantContainerWriteAccess).toHaveBeenCalledWith(
    accountId,
    principalId,
    "db1",
    "orders",
    expect.any(AbortSignal),
  );
  expect(button("Grant write access")).toBeDisabled();
  click("Check workspace identity access");
  await succeeded(
    "Check workspace identity access",
    /can write to db1 \/ orders \(Cosmos DB Built-in Data Contributor\)/,
  );

  jest.mocked(access.removeAllAccess).mockResolvedValue([`${accountId}/dbs/db1/colls/orders`]);
  click("Remove write access");
  await succeeded(
    "Remove write access",
    "Removed 1 role assignments of the Analytics workspace identity on this account: /dbs/db1/colls/orders.",
  );
  expect(access.removeAllAccess).toHaveBeenCalledWith(accountId, principalId, expect.any(AbortSignal));

  jest.mocked(api.deprovisionWorkspaceIdentity).mockResolvedValue(true);
  click("Delete workspace identity");
  await succeeded("Delete workspace identity", "Deleted the Analytics workspace identity.");
  expect(api.deprovisionWorkspaceIdentity).toHaveBeenCalledWith("fabric-token", workspace.id, expect.any(AbortSignal));
  for (const name of ["Remove write access", "Delete workspace identity", "Grant write access"]) {
    expect(button(name)).toBeDisabled();
  }
  expect(button("Create workspace identity")).toBeEnabled();
}, 120_000);

it("ignores results that arrive after the pane is closed", async () => {
  let finish: (value: api.FabricConnection[]) => void = () => undefined;
  jest.mocked(api.listConnections).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const { rerender } = render(<ReverseEtlApiChecks isOpen {...destinationProps} />);
  click("List connections");
  await waitFor(() => expect(api.listConnections).toHaveBeenCalled());
  const signal = jest.mocked(api.listConnections).mock.calls[0][1];
  expect(signal.aborted).toBe(false);
  rerender(<ReverseEtlApiChecks isOpen={false} {...destinationProps} />);
  await waitFor(() => expect(signal.aborted).toBe(true));
  await act(async () => finish([]));
  expect(within(rowOf("List connections")).queryByRole("status")).not.toBeInTheDocument();
});
