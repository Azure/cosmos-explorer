import "@testing-library/jest-dom";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ARMError } from "Utils/arm/request";
import { acquireToken, FabricAuthenticationRequiredError } from "Utils/FabricWorkspaces";
import { logConsoleInfo } from "Utils/NotificationConsoleUtils";
import { listConnections, listItems, listOneLakeTables } from "Utils/ReverseEtlApi";
import React from "react";
import { CreateCopyJobPanel } from "./CreateCopyJobPanel";
import { CopyJobDraftV1, discardDraft, saveDraft } from "./copyJobDraft";
import { CopyJobRow, scanCopyJobs } from "./copyJobScan";
import { runCreateCopyJob } from "./createCopyJobFlow";
import { loadEligibility, WorkspaceEligibility } from "./workspaceEligibility";

jest.mock("./workspaceEligibility", () => ({ loadEligibility: jest.fn() }));
jest.mock("./copyJobDraft", () => ({ discardDraft: jest.fn(), saveDraft: jest.fn() }));
jest.mock("./copyJobScan", () => ({ ...jest.requireActual("./copyJobScan"), scanCopyJobs: jest.fn() }));
jest.mock("./createCopyJobFlow", () => ({ ...jest.requireActual("./createCopyJobFlow"), runCreateCopyJob: jest.fn() }));
jest.mock("Utils/FabricWorkspaces", () => ({
  ...jest.requireActual("Utils/FabricWorkspaces"),
  acquireToken: jest.fn(),
}));
jest.mock("Utils/ReverseEtlApi", () => ({
  ...jest.requireActual("Utils/ReverseEtlApi"),
  listConnections: jest.fn(),
  listItems: jest.fn(),
  listOneLakeTables: jest.fn(),
}));
jest.mock("Utils/ReverseEtlCosmosAccess", () => ({}));
jest.mock("Utils/MsalUtils", () => ({ getMsalInstance: jest.fn() }));
jest.mock("Common/Logger", () => ({ logError: jest.fn() }));
jest.mock("Utils/NotificationConsoleUtils", () => ({
  logConsoleError: jest.fn(),
  logConsoleInfo: jest.fn(),
}));

jest.setTimeout(15000);

const target = {
  accountId: "account",
  documentEndpoint: "https://acct.documents.azure.com/",
  databaseId: "db",
  containerId: "orders",
};
const workspace = { id: "ws", displayName: "Sales workspace" };
const eligible: WorkspaceEligibility = { workspace, access: "admin", identityCanWrite: false };
const item = { id: "lake", type: "Lakehouse", displayName: "Sales lakehouse" };
const table = { schema: "dbo", name: "source" };
const otherTable = { schema: "finance", name: "source" };
const otherItem = { id: "report", type: "Report", displayName: "Quarterly report" };
const name = "cosmos-orders-source";
const draft: CopyJobDraftV1 = {
  version: 1,
  destination: { accountId: target.accountId, databaseId: target.databaseId, containerId: target.containerId },
  source: {
    workspaceId: workspace.id,
    workspaceName: workspace.displayName,
    itemId: item.id,
    itemName: item.displayName,
    itemType: "Lakehouse",
    schema: table.schema,
    table: table.name,
  },
  job: { displayName: "Saved job", runAfterCreation: false },
  step: "review",
  updatedAt: "2026-12-16T00:00:00Z",
};
const row: CopyJobRow = {
  workspace,
  job: { id: "duplicate", type: "CopyJob", displayName: "Existing job" },
  summary: { sourceWorkspaceId: workspace.id, sourceItemId: item.id, destinationContainers: [], activities: [] },
  activity: { schema: table.schema, table: table.name, containerId: target.containerId },
};
const onFinished = jest.fn();
const showPanel = async (existingRows: CopyJobRow[] = [], savedDraft?: CopyJobDraftV1) =>
  act(async () => {
    render(
      <CreateCopyJobPanel
        target={target}
        accountName="acct"
        existingRows={existingRows}
        draft={savedDraft}
        onFinished={onFinished}
      />,
    );
  });
// Footer and step buttons; the breadcrumb's step buttons share labels such as "Create".
const button = (name: string) => {
  const matches = screen.getAllByText(name, { selector: "button" }).filter((element) => !element.closest("nav"));
  expect(matches).toHaveLength(1);
  return matches[0];
};
const stepButton = (name: string) => within(screen.getByRole("navigation")).getByRole("button", { name });
const fabricUrl = (path: string) => `https://app.fabric.microsoft.com${path}?experience=fabric-developer`;
const click = (name: string) =>
  act(async () => {
    fireEvent.click(button(name));
  });
const pick = async (label: string, value: string) => {
  fireEvent.click(screen.getByLabelText(label));
  await act(async () => {
    fireEvent.click(screen.getByText(value, { selector: '[role="option"], [role="option"] *' }));
  });
};
const selectSource = async () => {
  if (!screen.getByRole("combobox", { name: "Workspace" }).textContent?.includes(workspace.displayName)) {
    await pick("Workspace", workspace.displayName);
  }
  if (!screen.getByRole("combobox", { name: "Lakehouse or warehouse" }).textContent?.includes(item.displayName)) {
    await pick("Lakehouse or warehouse", item.displayName);
  }
  if (!screen.getByRole("combobox", { name: "Table" }).textContent?.includes("dbo.source")) {
    await pick("Table", "dbo.source");
  }
};
const review = async (run = true) => {
  await selectSource();
  await click("Next");
  if (!run) {
    const runAfterCreation = screen.getByRole("switch", { name: "Run after creation" });
    fireEvent.click(screen.getByText("Run after creation"));
    expect(runAfterCreation).not.toBeChecked();
    fireEvent.click(runAfterCreation);
    expect(runAfterCreation).toBeChecked();
    fireEvent.click(screen.getByText("Run after creation"));
    expect(runAfterCreation).not.toBeChecked();
  }
  await click("Next");
  expect(button(run ? "Create and run" : "Create")).toBeEnabled();
};
const scriptEligibility = (result: WorkspaceEligibility) =>
  jest.mocked(loadEligibility).mockImplementation(async (_token, _target, emit, _signal, _concurrency, announce) => {
    announce?.([result.workspace]);
    emit(result);
  });

describe("resuming a draft", () => {
  it("restores a draft on Define job when it was closed there", async () => {
    await showPanel([], { ...draft, step: "job" });
    expect(await screen.findByRole("textbox", { name: "Copy job name" })).toHaveValue("Saved job");
    expect(stepButton("Define job")).toHaveAttribute("aria-current", "step");
    expect(stepButton("Review")).not.toHaveAttribute("aria-current");
    expect(listConnections).not.toHaveBeenCalled();
  });

  it("restores a valid draft on Review with the saved job settings", async () => {
    await showPanel([], draft);
    expect(await screen.findByText("Saved job")).toBeVisible();
    expect(stepButton("Review")).toHaveAttribute("aria-current", "step");
    expect(screen.getByRole("link", { name: "Sales workspace" })).toHaveAttribute("href", fabricUrl("/groups/ws"));
    expect(screen.getByRole("link", { name: "Sales lakehouse" })).toHaveAttribute(
      "href",
      fabricUrl("/groups/ws/lakehouses/lake"),
    );
    expect(screen.getByRole("link", { name: "dbo.source" })).toBeVisible();
    expect(screen.getByText("Doesn't run after creation")).toBeVisible();
    expect(button("Create")).toBeEnabled();
  });

  it("keeps the workspace and item selected when the saved table is gone", async () => {
    jest.mocked(listOneLakeTables).mockResolvedValue({ schemas: 1, tables: [otherTable] });
    await showPanel([], draft);
    expect(await screen.findByText("The table dbo.source no longer exists in Sales lakehouse.")).toBeVisible();
    expect(stepButton("Select source")).toHaveAttribute("aria-current", "step");
    expect(screen.getByRole("combobox", { name: "Workspace" })).toHaveTextContent("Sales workspace");
    expect(screen.getByRole("combobox", { name: "Lakehouse or warehouse" })).toHaveTextContent("Sales lakehouse");
    await pick("Table", "finance.source");
    expect(screen.queryByText("The table dbo.source no longer exists in Sales lakehouse.")).not.toBeInTheDocument();
    await click("Next");
    expect(screen.getByRole("textbox", { name: "Copy job name" })).toHaveValue("Saved job");
    expect(screen.getByRole("switch", { name: "Run after creation" })).not.toBeChecked();
  });

  it("resumes the create flow with the saved copy job ID", async () => {
    jest.mocked(runCreateCopyJob).mockImplementation(async (_token, _input, status) => {
      status({ id: "copyJob", state: "alreadyDone" });
      return { copyJobId: "partial", runStarted: false };
    });
    await showPanel([], { ...draft, step: "progress", copyJobId: "partial" });
    await waitFor(() => expect(runCreateCopyJob).toHaveBeenCalledTimes(1));
    expect(jest.mocked(runCreateCopyJob).mock.calls[0][1]).toMatchObject({
      copyJobId: "partial",
      displayName: "Saved job",
      runAfterCreation: false,
    });
    expect(stepButton("Create")).toHaveAttribute("aria-current", "step");
    expect(screen.getByText("Already in place")).toBeVisible();
  });

  it("resumes a created job even when it appears in the existing rows", async () => {
    jest.mocked(runCreateCopyJob).mockResolvedValue({ copyJobId: "duplicate", runStarted: false });
    await showPanel([row], { ...draft, step: "progress", copyJobId: "DUPLICATE" });
    await waitFor(() => expect(runCreateCopyJob).toHaveBeenCalledTimes(1));
    expect(jest.mocked(runCreateCopyJob).mock.calls[0][1].copyJobId).toBe("DUPLICATE");
    expect(screen.queryByText(/A copy job already copies this table/)).not.toBeInTheDocument();
  });

  it("clears the draft job ID when the user selects a different table", async () => {
    jest.mocked(listOneLakeTables).mockResolvedValue({ schemas: 1, tables: [otherTable] });
    jest.mocked(runCreateCopyJob).mockResolvedValue({ copyJobId: "new", runStarted: false });
    await showPanel([], { ...draft, step: "progress", copyJobId: "old" });
    expect(await screen.findByText("The table dbo.source no longer exists in Sales lakehouse.")).toBeVisible();
    await pick("Table", "finance.source");
    await click("Next");
    await click("Next");
    await click("Create");
    expect(jest.mocked(runCreateCopyJob).mock.calls[0][1].copyJobId).toBeUndefined();
    expect(jest.mocked(saveDraft).mock.calls.map(([saved]) => saved.copyJobId)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("reports an unavailable workspace and clears the message on selection", async () => {
    await showPanel([], { ...draft, source: { ...draft.source, workspaceId: "gone", workspaceName: "Old" } });
    expect(await screen.findByText("The workspace Old is no longer available.")).toBeVisible();
    await pick("Workspace", workspace.displayName);
    expect(screen.queryByText("The workspace Old is no longer available.")).not.toBeInTheDocument();
  }, 60000);

  it("reports an ineligible workspace using the picker reason", async () => {
    scriptEligibility({ ...eligible, reason: "viewer" });
    await showPanel([], draft);
    expect(
      await screen.findByText(
        "This workspace can no longer be used: You need the Contributor role or higher to create a copy job.",
      ),
    ).toBeVisible();
    expect(stepButton("Select source")).toHaveAttribute("aria-current", "step");
  });

  it("reports workspace lookup errors using the picker error text", async () => {
    scriptEligibility({ ...eligible, error: new Error("offline") });
    await showPanel([], draft);
    expect(
      await screen.findByText("This workspace can no longer be used: This workspace couldn't be checked: offline"),
    ).toBeVisible();
    expect(stepButton("Select source")).toHaveAttribute("aria-current", "step");
  });

  it("reports a missing item and blocks an existing duplicate on Source", async () => {
    jest.mocked(listItems).mockResolvedValueOnce([otherItem]);
    const { unmount } = render(
      <CreateCopyJobPanel target={target} accountName="acct" existingRows={[]} draft={draft} onFinished={onFinished} />,
    );
    expect(await screen.findByText("Sales lakehouse is no longer available.")).toBeVisible();
    unmount();
    await showPanel([row], draft);
    expect(
      await screen.findByText(/A copy job already copies this table into this container: Existing job/),
    ).toBeVisible();
    expect(stepButton("Select source")).toHaveAttribute("aria-current", "step");
    expect(button("Next")).toBeDisabled();
  });
});

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(acquireToken).mockReset();
  jest.mocked(loadEligibility).mockReset();
  jest.mocked(listItems).mockReset();
  jest.mocked(listOneLakeTables).mockReset();
  jest.mocked(listConnections).mockReset();
  jest.mocked(scanCopyJobs).mockReset();
  jest.mocked(runCreateCopyJob).mockReset();
  jest.mocked(acquireToken).mockImplementation(async (resource) => `${resource}-token`);
  scriptEligibility(eligible);
  jest.mocked(listItems).mockResolvedValue([item, otherItem]);
  jest.mocked(listOneLakeTables).mockResolvedValue({ schemas: 2, tables: [table, otherTable] });
  jest.mocked(listConnections).mockResolvedValue([]);
  jest.mocked(scanCopyJobs).mockResolvedValue(undefined);
});

it("uses the requested wizard titles and separates navigation from cancel", async () => {
  await showPanel();
  const navigation = screen.getByRole("navigation", { name: "Copy job setup steps" });
  expect(
    within(navigation)
      .getAllByRole("button")
      .map((step) => step.textContent),
  ).toEqual(["Select source", "Define job", "Review", "Create"]);
  const footer = screen.getByRole("toolbar");
  const groups = within(footer).getAllByRole("presentation");
  expect(groups).toHaveLength(2);
  expect(within(groups[0]).getByRole("button", { name: "Next" })).toBeVisible();
  expect(within(groups[1]).getByRole("button", { name: "Cancel" })).toBeVisible();
});

it("lists pending workspaces and disables ineligible and failed workspaces with their reasons", async () => {
  const results: WorkspaceEligibility[] = [
    { ...eligible, workspace: { id: "my", displayName: "Personal" }, reason: "personal" },
    { ...eligible, workspace: { id: "view", displayName: "Viewer" }, reason: "viewer" },
    { ...eligible, workspace: { id: "missing", displayName: "Missing identity" }, reason: "noIdentityNotAdmin" },
    { ...eligible, workspace: { id: "grant", displayName: "Cannot grant" }, reason: "cannotGrantAccess" },
    { ...eligible, workspace: { id: "err", displayName: "Failed" }, error: new Error("offline") },
  ];
  let finish: () => void = () => undefined;
  jest.mocked(loadEligibility).mockImplementation(async (_token, _target, emit, _signal, _concurrency, announce) => {
    announce?.([...results.map((r) => r.workspace), workspace]);
    results.forEach(emit);
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    emit(eligible);
  });
  await showPanel();
  const dropdown = screen.getByRole("combobox", { name: /Workspace/ });
  fireEvent.click(dropdown);
  const pending = screen.getByRole("option", { name: `${workspace.displayName} Checking workspace…` });
  expect(pending).toHaveAttribute("aria-disabled", "true");
  expect(within(pending).getByRole("progressbar", { name: "Checking workspace…" })).toBeInTheDocument();
  for (const reason of [
    "My workspace isn't supported yet.",
    "You need the Contributor role or higher to create a copy job.",
    "No workspace identity. A workspace Admin needs to create one.",
    "The workspace identity can't write to this container, and you can't grant it access.",
    "This workspace couldn't be checked: offline",
  ]) {
    expect(screen.getByText(reason).closest('[role="option"]')).toHaveAttribute("aria-disabled", "true");
  }
  await act(async () => finish());
  expect(pending).not.toHaveAttribute("aria-disabled", "true");
}, 60000);

it("blocks a listed duplicate at Source and a newly discovered duplicate at Review", async () => {
  const duplicateMessage = "A copy job already copies this table into this container: Existing job.";
  await showPanel([row]);
  await selectSource();
  expect(screen.getByText(duplicateMessage)).toBeVisible();
  expect(screen.getByRole("link", { name: "Open in Fabric" })).toHaveAttribute(
    "href",
    fabricUrl("/groups/ws/copyjobs/duplicate"),
  );
  expect(button("Next")).toBeDisabled();
  await pick("Table", "finance.source");
  await click("Next");
  await click("Next");
  jest.mocked(scanCopyJobs).mockImplementationOnce(async (_token, _target, emit) => {
    emit({ kind: "match", row: { ...row, activity: { ...row.activity, schema: otherTable.schema } } });
  });
  await click("Create and run");
  expect(screen.getByText(duplicateMessage)).toBeVisible();
  expect(button("Create and run")).toBeDisabled();
  expect(scanCopyJobs).toHaveBeenCalledWith(
    "fabric-token",
    target,
    expect.any(Function),
    expect.anything(),
    undefined,
    workspace.id,
  );
  expect(runCreateCopyJob).not.toHaveBeenCalled();
}, 60000);

it("prefills the job name and blocks empty names and names used by any workspace item", async () => {
  await showPanel();
  await selectSource();
  await click("Next");
  const input = screen.getByRole("textbox", { name: "Copy job name" });
  expect(input).toHaveAttribute("maxlength", "256");
  expect(input).toHaveValue(name);
  expect(screen.getByRole("switch", { name: "Run after creation" })).toBeChecked();
  fireEvent.change(input, { target: { value: "   " } });
  expect(screen.getByText("Enter a copy job name.")).toBeVisible();
  expect(button("Next")).toBeDisabled();
  fireEvent.change(input, { target: { value: "quarterly REPORT" } });
  expect(screen.getByText("A copy job named quarterly REPORT already exists in this workspace.")).toBeVisible();
  expect(button("Next")).toBeDisabled();
  fireEvent.change(input, { target: { value: "x".repeat(257) } });
  expect(screen.getByText("Copy job names can't exceed 256 characters.")).toBeVisible();
  expect(button("Next")).toBeDisabled();
}, 60000);

it("automatically selects the only available workspace, source item, and table", async () => {
  jest.mocked(listItems).mockResolvedValue([item]);
  jest.mocked(listOneLakeTables).mockResolvedValue({ schemas: 1, tables: [table] });
  await showPanel();
  await waitFor(() => {
    expect(screen.getByRole("combobox", { name: "Workspace" })).toHaveTextContent(workspace.displayName);
    expect(screen.getByRole("combobox", { name: "Lakehouse or warehouse" })).toHaveTextContent(item.displayName);
    expect(screen.getByRole("combobox", { name: "Table" })).toHaveTextContent("dbo.source");
  });
  expect(button("Next")).toBeEnabled();
}, 60000);

it("reviews only needed changes and checks again when re-entering Review", async () => {
  scriptEligibility({
    ...eligible,
    identity: { applicationId: "app", servicePrincipalId: "principal" },
    identityCanWrite: true,
  });
  await showPanel();
  await review();
  expect(stepButton("Review")).toHaveAttribute("aria-current", "step");
  expect(screen.getByText("Create connection Cosmos DB acct · Sales workspace")).toBeVisible();
  expect(screen.getByText(`Create copy job ${name}`)).toBeVisible();
  expect(screen.getByText("Start a run of the copy job")).toBeVisible();
  expect(screen.queryByText(/Create a workspace identity|Grant Cosmos DB Built-in/)).not.toBeInTheDocument();
  expect(screen.getByText("acct")).toBeVisible();
  expect(screen.getByText("db")).toBeVisible();
  expect(screen.getByText("Runs after creation")).toBeVisible();
  await click("Previous");
  jest.mocked(listConnections).mockResolvedValue([
    {
      id: "conn",
      displayName: "Cosmos DB acct · Sales workspace",
      credentialType: "WorkspaceIdentity",
      type: "CosmosDB",
      path: target.documentEndpoint,
    },
  ]);
  await click("Next");
  expect(screen.getByText("Use existing connection Cosmos DB acct · Sales workspace")).toBeVisible();
  expect(button("Create and run")).toBeEnabled();
}, 60000);

it("refreshes a list without clearing the selection and labels what is loading", async () => {
  await showPanel();
  await selectSource();
  let finish: (value: { schemas: number; tables: (typeof table)[] }) => void = () => undefined;
  jest.mocked(listOneLakeTables).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Refresh tables" }));
  });
  expect(screen.getByText("Loading tables…")).toBeVisible();
  await act(async () => finish({ schemas: 1, tables: [{ ...table }] }));
  expect(screen.queryByText("Loading tables…")).not.toBeInTheDocument();
  expect(screen.getByRole("combobox", { name: "Table" })).toHaveTextContent("dbo.source");
  expect(button("Next")).toBeEnabled();
  expect(listOneLakeTables).toHaveBeenCalledTimes(2);
}, 60000);

it("goes back from the breadcrumb and the review edit buttons, but not forward", async () => {
  await showPanel();
  await review();
  expect(stepButton("Create")).toHaveAttribute("aria-disabled", "true");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Edit job" }));
  });
  expect(screen.getByRole("textbox", { name: "Copy job name" })).toHaveValue(name);
  await act(async () => {
    fireEvent.click(stepButton("Select source"));
  });
  expect(stepButton("Select source")).toHaveAttribute("aria-current", "step");
  expect(screen.getByRole("combobox", { name: "Table" })).toHaveTextContent("dbo.source");
}, 60000);

it("marks a failed step in red and explains how to recover from an expired Azure sign-in", async () => {
  const expired = new ARMError("The access token expiry UTC time is earlier than current UTC time.");
  expired.code = "ExpiredAuthenticationToken";
  jest.mocked(runCreateCopyJob).mockImplementationOnce(async (_token, _input, status) => {
    status({ id: "identity", state: "alreadyDone" });
    status({ id: "access", state: "failed", error: expired });
    throw expired;
  });
  await showPanel();
  await review();
  await click("Create and run");
  const access = screen.getByRole("row", { name: /Grant access to the container/ });
  expect(within(access).getByText("Failed")).toBeVisible();
  expect(
    within(access).getByText(
      "Your Azure sign-in has expired. Select Retry. If it fails again, reload Data Explorer: your progress is saved, and you can resume from OneLake copy jobs.",
    ),
  ).toBeVisible();
  expect(within(screen.getByRole("row", { name: /Create connection/ })).getByText("Not started")).toBeVisible();
  expect(button("Retry")).toBeEnabled();
}, 60000);

it("saves the created ID, reports operation outcomes and discards the draft on success", async () => {
  jest.mocked(runCreateCopyJob).mockImplementation(async (getToken, input, status, haveId) => {
    expect(await getToken()).toBe("fabric-token");
    expect(input).toMatchObject({
      target,
      workspace,
      sourceItem: { id: item.id, type: item.type },
      table,
      displayName: name,
      runAfterCreation: false,
      description: "Created by Azure Cosmos DB Data Explorer.",
    });
    status({ id: "identity", state: "alreadyDone" });
    haveId("new");
    status({ id: "run", state: "skipped" });
    return { copyJobId: "new", runStarted: false };
  });
  await showPanel();
  await review(false);
  await click("Create");
  expect(screen.getByText("Already in place")).toBeVisible();
  expect(screen.getByText("Not requested")).toBeVisible();
  expect(jest.mocked(saveDraft).mock.calls.map(([draft]) => [draft.step, draft.copyJobId])).toEqual([
    ["job", undefined],
    ["review", undefined],
    ["progress", undefined],
    ["progress", "new"],
  ]);
  expect(discardDraft).toHaveBeenCalledWith({ accountId: target.accountId, databaseId: "db", containerId: "orders" });
  expect(logConsoleInfo).toHaveBeenCalledWith(`Copy job ${name} was created successfully.`);
  await click("View job");
  expect(onFinished).toHaveBeenCalledWith({ copyJobId: "new", viewJob: true });
}, 60000);

it("keeps the draft on failure and retries the flow with the ID already received", async () => {
  jest
    .mocked(runCreateCopyJob)
    .mockImplementationOnce(async (_token, _input, status, haveId) => {
      haveId("partial");
      const error = new FabricAuthenticationRequiredError();
      status({ id: "run", state: "failed", error });
      throw error;
    })
    .mockResolvedValueOnce({ copyJobId: "partial", runStarted: true });
  await showPanel();
  await review();
  await click("Create and run");
  expect(button("Retry")).toBeEnabled();
  expect(button("Close")).toBeEnabled();
  await click("Authorize");
  expect(acquireToken).toHaveBeenCalledWith("fabric", true);
  expect(discardDraft).not.toHaveBeenCalled();
  await click("Retry");
  expect(button("View job")).toBeEnabled();
  expect(jest.mocked(runCreateCopyJob).mock.calls[1][1].copyJobId).toBe("partial");
  expect(scanCopyJobs).toHaveBeenCalledTimes(1);
}, 60000);
