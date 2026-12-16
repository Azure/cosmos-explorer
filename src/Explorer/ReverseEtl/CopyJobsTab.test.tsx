import "@testing-library/jest-dom";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { CopyJobsTab } from "Explorer/ReverseEtl/CopyJobsTab";
import { CopyJobRow, CopyJobScanEvent, scanCopyJobs } from "Explorer/ReverseEtl/copyJobScan";
import { FabricAuthenticationRequiredError, acquireToken, isTestTokenAllowed } from "Utils/FabricWorkspaces";
import { cancelJobInstance, listJobInstances, runCopyJob } from "Utils/ReverseEtlApi";
import React from "react";

jest.mock("Explorer/ReverseEtl/copyJobScan", () => ({ scanCopyJobs: jest.fn() }));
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
jest.mock("Common/Logger", () => ({ logError: jest.fn() }));

const workspace = { id: "workspace", displayName: "Sales workspace" };
const activity = { schema: "dbo", table: "orders", containerId: "orders" };
const row: CopyJobRow = {
  workspace,
  job: { id: "daily", displayName: "Daily orders", type: "CopyJob" },
  sourceItem: { id: "source", displayName: "Sales lakehouse", type: "Lakehouse" },
  summary: { sourceItemId: "source", activities: [activity] },
  activity,
  connection: { id: "connection", displayName: "Sales account", type: "CosmosDB" },
};
const secondRow = { ...row, job: { ...row.job, id: "weekly", displayName: "Weekly orders" } };
const start = "2026-12-15T12:00:00Z";
const end = "2026-12-15T12:05:00Z";
const completed = { id: "first-run", status: "Completed", startTimeUtc: start, endTimeUtc: end };

const scriptScan = (...events: CopyJobScanEvent[]) =>
  jest.mocked(scanCopyJobs).mockImplementationOnce(async (_token, _target, emit) => events.forEach(emit));
const renderTab = () => render(<CopyJobsTab databaseId="sales" containerId="orders" />);

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(acquireToken).mockResolvedValue("token");
  jest.mocked(isTestTokenAllowed).mockReturnValue(false);
  jest.mocked(listJobInstances).mockResolvedValue([]);
});

it("links to Fabric and displays each matching job with its latest run", async () => {
  scriptScan({ kind: "match", row }, { kind: "match", row: secondRow });
  jest.mocked(listJobInstances).mockResolvedValueOnce([completed]).mockResolvedValueOnce([]);
  renderTab();
  const daily = within(await screen.findByRole("row", { name: /Daily orders/ }));
  const href = "https://app.fabric.microsoft.com/groups/workspace/copyjobs/daily";
  expect(daily.getByRole("link", { name: "Daily orders" })).toHaveAttribute("href", href);
  expect(daily.getByText("Sales workspace")).toBeVisible();
  expect(daily.getByText("Sales lakehouse / dbo.orders")).toBeVisible();
  expect(daily.getByText("Sales account")).toBeVisible();
  expect(
    await daily.findByText(`Completed · ${new Date(start).toLocaleString()} – ${new Date(end).toLocaleString()}`),
  ).toBeVisible();
  expect(within(screen.getByRole("row", { name: /Weekly orders/ })).getByText("Never run")).toBeVisible();
  expect(screen.getByRole("link", { name: "Manage connections" })).toHaveAttribute(
    "href",
    "https://app.fabric.microsoft.com/groups/me/gateways",
  );
  expect(screen.getByRole("button", { name: "New copy job" })).toBeDisabled();
  expect(screen.queryByText("Set test tokens")).not.toBeInTheDocument();

  fireEvent.click(daily.getByRole("button", { name: "Actions" }));
  expect(screen.getByRole("menuitem", { name: "Cancel run" })).toHaveAttribute("aria-disabled", "true");
  expect(screen.getByRole("menuitem", { name: "Open in Fabric" })).toHaveAttribute("href", href);
});

it("groups unconfirmed jobs separately and offers a retry for each incomplete scan count", async () => {
  scriptScan(
    { kind: "unconfirmed", row: { ...row, sourceItem: undefined, connection: undefined } },
    { kind: "unreadable", workspace, job: secondRow.job },
    { kind: "workspaceFailed", workspace, error: new Error("Unavailable") },
  );
  scriptScan();
  renderTab();
  expect(await screen.findByRole("heading", { name: "Destination account can't be confirmed" })).toBeVisible();
  expect(
    screen.getByText(
      "You don't have access to the connection these copy jobs use, so the destination account can't be confirmed.",
    ),
  ).toBeVisible();
  const unconfirmed = within(screen.getAllByRole("table")[1]);
  expect(unconfirmed.getByRole("link", { name: "Daily orders" })).toBeVisible();
  expect(unconfirmed.getByText("source / dbo.orders")).toBeVisible();
  expect(await unconfirmed.findByText("Never run")).toBeVisible();
  expect(screen.getByText("1 copy jobs couldn't be checked.")).toBeVisible();
  expect(screen.getByText("1 workspaces couldn't be checked.")).toBeVisible();
  const retries = screen.getAllByRole("button", { name: "Retry" });
  expect(retries).toHaveLength(2);
  fireEvent.click(retries[0]);
  expect(await screen.findByText("No copy jobs write to this container yet.")).toBeVisible();
  expect(scanCopyJobs).toHaveBeenCalledTimes(2);
});

it("re-reads only the selected job after running or canceling it", async () => {
  scriptScan({ kind: "match", row }, { kind: "match", row: secondRow });
  renderTab();
  expect(await screen.findAllByText("Never run")).toHaveLength(2);
  const daily = within(screen.getByRole("row", { name: /Daily orders/ }));
  jest
    .mocked(listJobInstances)
    .mockClear()
    .mockResolvedValueOnce([{ id: "new", status: "InProgress", startTimeUtc: start }]);
  fireEvent.click(daily.getByRole("button", { name: "Actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Run now" }));
  expect(await daily.findByText(`InProgress · ${new Date(start).toLocaleString()}`)).toBeVisible();
  expect(runCopyJob).toHaveBeenCalledWith("token", "workspace", "daily", expect.anything());
  expect(listJobInstances).toHaveBeenCalledTimes(1);
  expect(listJobInstances).toHaveBeenCalledWith("token", "workspace", "daily", expect.anything());

  fireEvent.click(daily.getByRole("button", { name: "Actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Cancel run" }));
  expect(await daily.findByText("Never run")).toBeVisible();
  expect(cancelJobInstance).toHaveBeenCalledWith("token", "workspace", "daily", "new", expect.anything());
  expect(listJobInstances).toHaveBeenCalledTimes(2);
  expect(listJobInstances).toHaveBeenLastCalledWith("token", "workspace", "daily", expect.anything());
  expect(scanCopyJobs).toHaveBeenCalledTimes(1);
});

it("shows rows during the scan and aborts the old scan on Refresh and on unmount", async () => {
  jest.mocked(scanCopyJobs).mockImplementationOnce(async (_token, _target, emit, signal) => {
    emit({ kind: "match", row });
    emit({ kind: "progress", scanned: 1, total: 3 });
    await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
  });
  scriptScan({ kind: "match", row: secondRow });
  const { unmount } = renderTab();
  expect(await screen.findByText("Checking workspaces: 1 of 3")).toBeVisible();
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
  fireEvent.click(screen.getByRole("button", { name: "Authorize" }));
  expect(await screen.findByRole("link", { name: "Daily orders" })).toBeVisible();
  expect(acquireToken).toHaveBeenCalledWith("fabric", true);
  expect(scanCopyJobs).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(error.message)).not.toBeInTheDocument();
});
