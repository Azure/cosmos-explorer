import "@testing-library/jest-dom";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { CommandButtonComponentProps } from "Explorer/Controls/CommandButton/CommandButtonComponent";
import { CopyJobsTab } from "Explorer/ReverseEtl/CopyJobsTab";
import { CopyJobDraftV1, discardDraft, loadDraft } from "Explorer/ReverseEtl/copyJobDraft";
import { CopyJobRow, CopyJobScanEvent, scanCopyJobs } from "Explorer/ReverseEtl/copyJobScan";
import { FabricAuthenticationRequiredError, acquireToken } from "Utils/FabricWorkspaces";
import { cancelJobInstance, listJobInstances, runCopyJob } from "Utils/ReverseEtlApi";
import { logConsoleError } from "Utils/NotificationConsoleUtils";
import { useSidePanel } from "hooks/useSidePanel";
import React from "react";

jest.mock("Explorer/ReverseEtl/copyJobScan", () => ({ scanCopyJobs: jest.fn() }));
jest.mock("Explorer/ReverseEtl/copyJobDraft", () => ({ loadDraft: jest.fn(), discardDraft: jest.fn() }));
jest.mock("Utils/ReverseEtlApi", () => ({
  listJobInstances: jest.fn(),
  runCopyJob: jest.fn(),
  cancelJobInstance: jest.fn(),
}));
jest.mock("Utils/FabricWorkspaces", () => ({
  ...jest.requireActual("Utils/FabricWorkspaces"),
  acquireToken: jest.fn(),
  isTestTokenAllowed: jest.fn(),
}));
jest.mock("Utils/MsalUtils", () => ({ getMsalInstance: jest.fn() }));
jest.mock("Utils/NotificationConsoleUtils", () => ({ logConsoleError: jest.fn() }));
jest.mock("Common/Logger", () => ({ logError: jest.fn() }));

const openSidePanel = useSidePanel.getState().openSidePanel;
const mockOpenSidePanel = jest.fn(openSidePanel);
const workspace = { id: "workspace", displayName: "Sales workspace" };
const activity = { schema: "dbo", table: "orders", containerId: "orders" };
const row: CopyJobRow = {
  workspace,
  job: { id: "daily", displayName: "Daily orders", type: "CopyJob" },
  sourceItem: { id: "source", displayName: "Sales lakehouse", type: "Lakehouse" },
  summary: { sourceItemId: "source", destinationContainers: [activity.containerId], activities: [activity] },
  activity,
  connection: { id: "connection", displayName: "Sales account", type: "CosmosDB" },
};
const secondRow = { ...row, job: { ...row.job, id: "weekly", displayName: "Weekly orders" } };
const start = "2026-12-15T12:00:00Z";
const end = "2026-12-15T12:01:44Z";
const completed = { id: "first-run", status: "Completed", startTimeUtc: start, endTimeUtc: end };
const draft: CopyJobDraftV1 = {
  version: 1,
  destination: { accountId: "", databaseId: "sales", containerId: "orders" },
  source: {
    workspaceId: "workspace",
    workspaceName: "Sales workspace",
    itemId: "source",
    itemName: "Sales lakehouse",
    itemType: "Lakehouse",
    schema: "dbo",
    table: "orders",
  },
  job: { displayName: "Draft job", runAfterCreation: true },
  step: "review",
  updatedAt: "2026-12-16T00:00:00Z",
};

const scriptScan = (...events: CopyJobScanEvent[]) =>
  jest.mocked(scanCopyJobs).mockImplementationOnce(async (_token, _target, emit) => events.forEach(emit));
const renderTab = (autoOpenDraft = true, openNewJobOnMount = false) => {
  const Harness = () => {
    const [buttons, setButtons] = React.useState<CommandButtonComponentProps[]>([]);
    return (
      <>
        <div role="toolbar" aria-label="Data Explorer">
          {buttons.map((button) => (
            <button
              key={button.commandButtonLabel}
              id={button.id}
              onClick={(event) => button.onCommandClick?.(event)}
              disabled={button.disabled}
            >
              {button.commandButtonLabel}
            </button>
          ))}
        </div>
        <CopyJobsTab
          databaseId="sales"
          containerId="orders"
          autoOpenDraft={autoOpenDraft}
          openNewJobOnMount={openNewJobOnMount}
          onCommandBarButtonsChange={setButtons}
        />
      </>
    );
  };
  return render(<Harness />);
};
const waitForScan = async (count: number) => {
  await waitFor(() => expect(scanCopyJobs).toHaveBeenCalledTimes(count));
  await act(async () => {
    await jest.mocked(scanCopyJobs).mock.results[count - 1].value;
  });
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(scanCopyJobs).mockReset();
  jest.mocked(listJobInstances).mockReset();
  jest.mocked(acquireToken).mockReset();
  jest.mocked(loadDraft).mockReset();
  mockOpenSidePanel.mockReset();
  mockOpenSidePanel.mockImplementation(openSidePanel);
  useSidePanel.setState({ isOpen: false, openSidePanel: mockOpenSidePanel });
  jest.mocked(acquireToken).mockResolvedValue("token");
  jest.mocked(listJobInstances).mockResolvedValue([]);
  jest.mocked(loadDraft).mockReturnValue(undefined);
});

it("opens the new copy job wizard explicitly without waiting for a successful scan", async () => {
  jest.mocked(acquireToken).mockRejectedValue(new Error("Fabric unavailable"));
  renderTab(true, true);
  await waitFor(() => expect(mockOpenSidePanel).toHaveBeenCalledTimes(1));
  expect(mockOpenSidePanel.mock.calls[0][1].props).toMatchObject({
    target: { databaseId: "sales", containerId: "orders" },
    draft: undefined,
  });
  expect(await screen.findByText("Fabric unavailable")).toBeVisible();
  expect(mockOpenSidePanel).toHaveBeenCalledTimes(1);
});

it("shows a saved draft and discards it from the banner", async () => {
  jest.mocked(loadDraft).mockReturnValue(draft);
  scriptScan({ kind: "match", row });
  renderTab();
  expect(
    await screen.findByText("Copy job setup wasn't finished: Sales lakehouse / dbo.orders, stopped at Review."),
  ).toBeVisible();
  await waitForScan(1);
  fireEvent.click(screen.getByRole("button", { name: "Discard" }));
  expect(discardDraft).toHaveBeenCalledWith(expect.objectContaining(draft.destination));
  expect(screen.queryByText(/Copy job setup wasn't finished/)).not.toBeInTheDocument();
});

it("asks before starting over and opens a blank pane after discarding", async () => {
  jest.mocked(loadDraft).mockReturnValue(draft);
  scriptScan({ kind: "match", row });
  renderTab();
  await screen.findByText(/Copy job setup wasn't finished/);
  await waitForScan(1);
  fireEvent.click(screen.getByRole("button", { name: "New copy job" }));
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByText("Resume the unfinished setup, or start over?")).toBeVisible();
  fireEvent.click(within(dialog).getByRole("button", { name: "Start over" }));
  expect(discardDraft).toHaveBeenCalledWith(expect.objectContaining(draft.destination));
  expect(mockOpenSidePanel).toHaveBeenCalledTimes(1);
  expect(mockOpenSidePanel.mock.calls[0][1].props.draft).toBeUndefined();
  expect(screen.queryByText(/Copy job setup wasn't finished/)).not.toBeInTheDocument();
});

it("automatically opens the saved draft once for an empty first scan", async () => {
  jest.mocked(loadDraft).mockReturnValue(draft);
  scriptScan();
  scriptScan();
  renderTab();
  await waitFor(() => expect(mockOpenSidePanel).toHaveBeenCalledTimes(1));
  expect(mockOpenSidePanel.mock.calls[0][1].props.draft).toEqual(draft);
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitForScan(2);
  expect(mockOpenSidePanel).toHaveBeenCalledTimes(1);
});

it("shows the saved draft without automatically opening it when the tab is restored", async () => {
  jest.mocked(loadDraft).mockReturnValue(draft);
  scriptScan();
  renderTab(false);
  expect(await screen.findByText(/Copy job setup wasn't finished/)).toBeVisible();
  await waitForScan(1);
  expect(mockOpenSidePanel).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Resume" })).toBeEnabled();
});

it("refreshes the draft and scans when a copy-job pane is closed", async () => {
  scriptScan({ kind: "match", row });
  scriptScan({ kind: "match", row });
  scriptScan({ kind: "match", row });
  renderTab();
  await screen.findByRole("link", { name: "Daily orders" });
  await waitForScan(1);
  fireEvent.click(screen.getByRole("button", { name: "New copy job" }));
  jest.mocked(loadDraft).mockReturnValue(draft);
  act(() => {
    useSidePanel.getState().closeSidePanel();
  });
  expect(await screen.findByText(/Copy job setup wasn't finished/)).toBeVisible();
  expect(scanCopyJobs).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole("button", { name: "Resume" }));
  jest.mocked(loadDraft).mockReturnValue({ ...draft, step: "progress", copyJobId: "daily" });
  act(() => {
    useSidePanel.getState().closeSidePanel();
  });
  await waitForScan(2);

  fireEvent.click(screen.getByRole("button", { name: "Resume" }));
  const pane = mockOpenSidePanel.mock.calls[2][1];
  jest.mocked(loadDraft).mockReturnValue(undefined);
  act(() => {
    pane.props.onCreateStarted();
    pane.props.onFinished({ copyJobId: "daily", viewJob: true });
  });
  await waitForScan(3);
  expect(await screen.findByRole("row", { name: /Daily orders/ })).toHaveAttribute("aria-selected", "true");
}, 30000);

it("skips the single auto-open attempt while a panel or the draft dialog is open", async () => {
  useSidePanel.getState().openSidePanel("Other", <div />);
  mockOpenSidePanel.mockClear();
  scriptScan();
  const { unmount } = renderTab();
  await screen.findByText("Copy data from Fabric OneLake to this container in a few steps.");
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Learn more" })).toHaveAttribute(
    "href",
    "https://learn.microsoft.com/fabric/data-factory/what-is-copy-job",
  );
  expect(screen.getByRole("button", { name: "Start" })).toBeEnabled();
  expect(mockOpenSidePanel).not.toHaveBeenCalled();
  act(() => {
    useSidePanel.getState().closeSidePanel();
  });
  expect(mockOpenSidePanel).not.toHaveBeenCalled();
  unmount();

  jest.mocked(loadDraft).mockReturnValue(draft);
  let finishScan: () => void = () => undefined;
  jest.mocked(scanCopyJobs).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishScan = resolve;
      }),
  );
  renderTab();
  await waitFor(() => expect(scanCopyJobs).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole("button", { name: "New copy job" }));
  expect(screen.getByRole("dialog")).toBeVisible();
  await act(async () => finishScan());
  await waitForScan(2);
  expect(mockOpenSidePanel).not.toHaveBeenCalled();
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
  expect(mockOpenSidePanel).not.toHaveBeenCalled();
});

it("resumes from the banner and reloads the banner on refresh", async () => {
  scriptScan({ kind: "match", row });
  scriptScan({ kind: "match", row });
  renderTab();
  await screen.findByRole("link", { name: "Daily orders" });
  await waitForScan(1);
  jest.mocked(loadDraft).mockReturnValue(draft);
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByText(/Copy job setup wasn't finished/);
  await waitForScan(2);
  fireEvent.click(screen.getByRole("button", { name: "Resume" }));
  expect(mockOpenSidePanel.mock.calls[0][1].props.draft).toEqual(draft);
});

it("ignores a draft without a source", async () => {
  jest.mocked(loadDraft).mockReturnValue({ ...draft, source: undefined });
  scriptScan({ kind: "match", row });
  renderTab();
  await screen.findByRole("link", { name: "Daily orders" });
  await waitForScan(1);
  expect(screen.queryByText(/Copy job setup wasn't finished/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "New copy job" }));
  expect(mockOpenSidePanel.mock.calls[0][1].props.draft).toBeUndefined();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("does not automatically open after an unsuccessful first scan", async () => {
  jest.mocked(scanCopyJobs).mockRejectedValueOnce(new Error("offline"));
  scriptScan();
  renderTab();
  await screen.findByText("offline");
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByText("Copy data from Fabric OneLake to this container in a few steps.");
  expect(mockOpenSidePanel).not.toHaveBeenCalled();
});

it("links to Fabric and displays each matching job with its latest run", async () => {
  scriptScan(
    {
      kind: "match",
      row: {
        ...row,
        connection: {
          id: "connection",
          displayName: "Sales account",
          type: "CosmosDB",
          credentialType: "WorkspaceIdentity",
          myRole: "UserWithReshare",
        },
      },
    },
    { kind: "match", row: secondRow },
  );
  jest
    .mocked(listJobInstances)
    .mockResolvedValue([{ id: "waiting", status: "NotStarted", startTimeUtc: start }])
    .mockResolvedValueOnce([completed])
    .mockResolvedValueOnce([{ id: "waiting", status: "NotStarted", startTimeUtc: start }]);
  renderTab();
  const daily = within(await screen.findByRole("row", { name: /Daily orders/ }));
  const fabricUrl = (path: string) => `https://app.fabric.microsoft.com${path}?experience=fabric-developer`;
  const href = fabricUrl("/groups/workspace/copyjobs/daily");
  const lakehouse = fabricUrl("/groups/workspace/lakehouses/source");
  expect(
    within(screen.getAllByRole("table")[0])
      .getAllByRole("columnheader")
      .map((header) => header.textContent),
  ).toEqual(["CopyJob", "Source in Fabric", "Connection", "Last run", "Actions"]);
  expect(daily.getByRole("link", { name: "Daily orders" })).toHaveAttribute("href", href);
  expect(daily.getByText("Workspace:")).toBeVisible();
  expect(daily.getByText("OneLake Artifact:")).toBeVisible();
  expect(daily.getByText("Table:")).toBeVisible();
  expect(daily.getByRole("link", { name: "Sales workspace" })).toHaveAttribute("href", fabricUrl("/groups/workspace"));
  expect(daily.getByRole("link", { name: "Sales lakehouse" })).toHaveAttribute("href", lakehouse);
  expect(daily.getByRole("link", { name: "dbo.orders" })).toHaveAttribute("href", lakehouse);
  expect(daily.getByRole("link", { name: "Sales account" })).toHaveAttribute("href", fabricUrl("/groups/me/gateways"));
  expect(daily.getByText("Name:")).toBeVisible();
  expect(daily.getByText("Authentication:")).toBeVisible();
  expect(daily.getByText("Workspace identity")).toBeVisible();
  expect(daily.getByText("Your access:")).toBeVisible();
  expect(daily.getByText("User with resharing")).toBeVisible();
  expect(await daily.findByText("Complete")).toBeVisible();
  expect(daily.getByText("Status:")).toBeVisible();
  expect(daily.getByText("Start:")).toBeVisible();
  expect(daily.getByText(new Date(start).toLocaleString())).toBeVisible();
  expect(daily.getByText("End:")).toBeVisible();
  expect(daily.getByText(new Date(end).toLocaleString())).toBeVisible();
  expect(daily.getByText("Duration:")).toBeVisible();
  expect(daily.getByText("1 min 44s")).toBeVisible();
  const weekly = within(screen.getByRole("row", { name: /Weekly orders/ }));
  expect(weekly.getByText("Not Started")).toBeVisible();
  expect(weekly.getByText("Start:")).toBeVisible();
  expect(weekly.getByText(new Date(start).toLocaleString())).toBeVisible();
  expect(weekly.queryByText("End:")).not.toBeInTheDocument();
  expect(weekly.queryByText("Duration:")).not.toBeInTheDocument();
  expect(weekly.queryByText("Authentication:")).not.toBeInTheDocument();
  expect(weekly.queryByText("Your access:")).not.toBeInTheDocument();
  const manage = screen.getByRole("link", { name: "Manage connections in Fabric" });
  expect(manage).toHaveAttribute("href", fabricUrl("/groups/me/gateways"));
  expect(manage).toHaveAttribute("target", "_blank");
  expect(manage.querySelector("svg")).toBeInTheDocument();
  expect(screen.getByRole("table").compareDocumentPosition(manage)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(screen.getByRole("button", { name: "New copy job" })).toBeEnabled();
  expect(screen.queryByText("Set test tokens")).not.toBeInTheDocument();
  const toolbar = screen.getByRole("toolbar", { name: "Data Explorer" });
  expect(toolbar).toContainElement(screen.getByRole("button", { name: "New copy job" }));
  expect(within(toolbar).queryByRole("button", { name: "Manage connections in Fabric" })).not.toBeInTheDocument();
  expect(screen.queryByRole("toolbar", { name: "OneLake copy jobs" })).not.toBeInTheDocument();

  fireEvent.click(daily.getByRole("button", { name: "Actions" }));
  expect(screen.getByRole("menuitem", { name: "Cancel run" })).toHaveAttribute("aria-disabled", "true");
  const openInFabric = screen.getByRole("menuitem", { name: "Open in Fabric" });
  expect(openInFabric).toHaveAttribute("href", href);
  expect(openInFabric.querySelector("svg")).toBeInTheDocument();
}, 30000);

it("shows the account confirmation error only in the affected row and offers retries for incomplete scans", async () => {
  scriptScan(
    {
      kind: "unconfirmed",
      row: {
        ...row,
        sourceItem: undefined,
        connection: undefined,
        summary: { ...row.summary, destinationConnectionId: "33333333-3333-3333-3333-333333333333" },
      },
    },
    { kind: "match", row: secondRow },
    { kind: "unreadable", workspace, job: secondRow.job },
    { kind: "workspaceFailed", workspace, error: new Error("Unavailable") },
  );
  scriptScan();
  renderTab();
  const table = within(await screen.findByRole("table"));
  const unconfirmed = within(await table.findByRole("row", { name: /Daily orders/ }));
  const confirmed = within(await table.findByRole("row", { name: /Weekly orders/ }));
  const errorMessage = screen.getByRole("group", { name: "Destination account can't be confirmed" });
  expect(unconfirmed.getByRole("cell", { name: /Destination account can't be confirmed/ })).toContainElement(
    errorMessage,
  );
  expect(confirmed.queryByRole("group", { name: "Destination account can't be confirmed" })).not.toBeInTheDocument();
  expect(
    within(errorMessage).getByText(
      "This job uses a Fabric connection you can't access, so its name and destination account can't be confirmed. Ask the connection owner to share it, then refresh.",
    ),
  ).toBeVisible();
  expect(within(errorMessage).getByRole("link", { name: "Manage connections in Fabric" })).toHaveAttribute(
    "href",
    "https://app.fabric.microsoft.com/groups/me/gateways?experience=fabric-developer",
  );
  expect(unconfirmed.getByRole("link", { name: "Daily orders" })).toBeVisible();
  expect(unconfirmed.getByRole("link", { name: "source" })).toBeVisible();
  expect(unconfirmed.getByRole("link", { name: "dbo.orders" })).toBeVisible();
  expect(await unconfirmed.findByText("Never run")).toBeVisible();
  expect(screen.getByText("1 copy jobs couldn't be checked.")).toBeVisible();
  expect(screen.getByText("1 workspaces couldn't be checked.")).toBeVisible();
  const retries = screen.getAllByRole("button", { name: "Retry" });
  expect(retries).toHaveLength(2);
  fireEvent.click(retries[0]);
  expect(await screen.findByText("Copy data from Fabric OneLake to this container in a few steps.")).toBeVisible();
  expect(scanCopyJobs).toHaveBeenCalledTimes(2);
}, 30000);

it("re-reads only the selected job after running or canceling it", async () => {
  scriptScan({ kind: "match", row }, { kind: "match", row: secondRow });
  jest.mocked(listJobInstances).mockResolvedValue([completed]);
  renderTab();
  expect(await screen.findAllByText("Complete")).toHaveLength(2);
  const daily = within(screen.getByRole("row", { name: /Daily orders/ }));
  jest
    .mocked(listJobInstances)
    .mockClear()
    .mockResolvedValue([])
    .mockResolvedValueOnce([completed])
    .mockResolvedValueOnce([{ id: "new", status: "NotStarted", startTimeUtc: start }])
    .mockResolvedValueOnce([{ id: "new", status: "InProgress", startTimeUtc: start }]);
  fireEvent.click(daily.getByRole("button", { name: "Actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Run now" }));
  expect(await daily.findByText("Queued")).toBeVisible();
  expect(daily.queryByRole("progressbar")).not.toBeInTheDocument();
  expect(daily.queryByText("Complete")).not.toBeInTheDocument();
  await waitFor(() => expect(listJobInstances).toHaveBeenCalledTimes(3), { timeout: 10000 });
  expect(await daily.findByText("In Progress")).toBeVisible();
  expect(daily.getByText(new Date(start).toLocaleString())).toBeVisible();
  expect(runCopyJob).toHaveBeenCalledWith("token", "workspace", "daily", expect.anything());
  expect(listJobInstances).toHaveBeenCalledTimes(3);
  expect(listJobInstances).toHaveBeenCalledWith("token", "workspace", "daily", expect.anything());

  fireEvent.click(daily.getByRole("button", { name: "Actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Cancel run" }));
  expect(await daily.findByText("Never run")).toBeVisible();
  expect(cancelJobInstance).toHaveBeenCalledWith("token", "workspace", "daily", "new", expect.anything());
  expect(listJobInstances).toHaveBeenCalledTimes(4);
  expect(listJobInstances).toHaveBeenLastCalledWith("token", "workspace", "daily", expect.anything());
  expect(scanCopyJobs).toHaveBeenCalledTimes(1);
}, 15000);

it("offers to retry checking a run that did not leave its previous state", async () => {
  jest.useFakeTimers();
  try {
    scriptScan({ kind: "match", row });
    jest.mocked(listJobInstances).mockResolvedValue([completed]);
    renderTab();
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText("Complete")).toBeVisible();

    jest.mocked(listJobInstances).mockClear().mockResolvedValue([completed]);
    fireEvent.click(screen.getByRole("button", { name: "Actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Run now" }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText("Queued")).toBeVisible();

    await act(async () => {
      await jest.advanceTimersByTimeAsync(60000);
    });
    expect(
      screen.getByText("The run didn't leave its previous state. Refresh the copy jobs and try again."),
    ).toBeVisible();
    expect(screen.getByText("Complete")).toBeVisible();

    jest.mocked(listJobInstances).mockResolvedValueOnce([{ id: "new", status: "NotStarted", startTimeUtc: start }]);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(
      screen.queryByText("The run didn't leave its previous state. Refresh the copy jobs and try again."),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Not Started")).toBeVisible();
    expect(runCopyJob).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});

it("polls an in-progress copy job every 30 seconds until it finishes", async () => {
  jest.useFakeTimers();
  try {
    scriptScan({ kind: "match", row });
    jest
      .mocked(listJobInstances)
      .mockResolvedValueOnce([{ id: "running", status: "InProgress", startTimeUtc: start }])
      .mockResolvedValueOnce([completed]);
    renderTab();

    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText("In Progress")).toBeVisible();
    expect(listJobInstances).toHaveBeenCalledTimes(1);

    await act(async () => {
      jest.advanceTimersByTime(29999);
      await Promise.resolve();
    });
    expect(listJobInstances).toHaveBeenCalledTimes(1);

    await act(async () => {
      jest.advanceTimersByTime(1);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(listJobInstances).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Complete")).toBeVisible();

    await act(async () => {
      jest.advanceTimersByTime(30000);
      await Promise.resolve();
    });
    expect(listJobInstances).toHaveBeenCalledTimes(2);
  } finally {
    jest.useRealTimers();
  }
});

it("keeps run, cancel, and delete actions unavailable when the destination is unconfirmed", async () => {
  scriptScan({ kind: "unconfirmed", row: { ...secondRow, connection: undefined } });
  renderTab();
  const unconfirmed = within(await screen.findByRole("row", { name: /Weekly orders/ }));
  await unconfirmed.findByText("Never run");
  fireEvent.click(unconfirmed.getByRole("button", { name: "Actions" }));
  expect(screen.getByRole("menuitem", { name: "Open in Fabric" })).toHaveAttribute(
    "href",
    "https://app.fabric.microsoft.com/groups/workspace/copyjobs/weekly?experience=fabric-developer",
  );
  expect(screen.queryByRole("menuitem", { name: "Run now" })).not.toBeInTheDocument();
  expect(screen.queryByRole("menuitem", { name: "Cancel run" })).not.toBeInTheDocument();
  expect(screen.queryByRole("menuitem", { name: "Delete" })).not.toBeInTheDocument();
}, 30000);

it("shows rows during the scan and aborts the old scan on Refresh and on unmount", async () => {
  jest.mocked(scanCopyJobs).mockImplementationOnce(async (_token, _target, emit, signal) => {
    emit({ kind: "match", row });
    emit({ kind: "progress", scanned: 1, total: 3 });
    await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
  });
  scriptScan({ kind: "match", row: secondRow });
  const { unmount } = renderTab();
  expect(screen.getAllByRole("table")[0]).toContainElement(await screen.findByText("Checking workspaces: 1 of 3"));
  expect(screen.getByRole("link", { name: "Daily orders" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect(await screen.findByRole("link", { name: "Weekly orders" })).toBeVisible();
  expect(screen.queryByText("Daily orders")).not.toBeInTheDocument();
  expect(screen.queryByText("Checking workspaces: 1 of 3")).not.toBeInTheDocument();
  const [first, second] = jest.mocked(scanCopyJobs).mock.calls;
  expect(first[3].aborted).toBe(true);
  unmount();
  expect(second[3].aborted).toBe(true);
});

it("offers interactive authorization after an auth error and rescans", async () => {
  const error = new FabricAuthenticationRequiredError();
  jest.mocked(scanCopyJobs).mockRejectedValueOnce(error);
  scriptScan({ kind: "match", row });
  renderTab();
  expect(await screen.findByText(error.message)).toBeVisible();
  expect(logConsoleError).toHaveBeenCalledWith(expect.stringContaining(`OneLake copy jobs: ${error.message}`));
  fireEvent.click(screen.getByRole("button", { name: "Authorize" }));
  expect(await screen.findByRole("link", { name: "Daily orders" })).toBeVisible();
  expect(acquireToken).toHaveBeenCalledWith("fabric", true);
  expect(scanCopyJobs).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(error.message)).not.toBeInTheDocument();
});
