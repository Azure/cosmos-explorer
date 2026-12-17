import { FluentProvider, webLightTheme } from "@fluentui/react-components";
import "@testing-library/jest-dom";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FabricAuthenticationRequiredError, acquireToken } from "Utils/FabricWorkspaces";
import { deleteConnection, deleteCopyJob, getWorkspaceIdentity } from "Utils/ReverseEtlApi";
import { getRoleAssignmentPermissions, removeContainerAccess } from "Utils/ReverseEtlCosmosAccess";
import React from "react";
import { DeleteCopyJobDialog } from "./DeleteCopyJobDialog";
import { CopyJobRow, readWorkspaceCopyJobs } from "./copyJobScan";

jest.mock("./copyJobScan", () => ({ readWorkspaceCopyJobs: jest.fn() }));
jest.mock("Utils/FabricWorkspaces", () => ({
  ...jest.requireActual("Utils/FabricWorkspaces"),
  acquireToken: jest.fn(),
}));
jest.mock("Utils/MsalUtils", () => ({ getMsalInstance: jest.fn() }));
jest.mock("Utils/ReverseEtlApi", () => ({
  deleteConnection: jest.fn(),
  deleteCopyJob: jest.fn(),
  getWorkspaceIdentity: jest.fn(),
}));
jest.mock("Utils/ReverseEtlCosmosAccess", () => ({
  getRoleAssignmentPermissions: jest.fn(),
  removeContainerAccess: jest.fn(),
}));

const target = { accountId: "account", documentEndpoint: "", databaseId: "db", containerId: "orders" };
const activity = { table: "source", containerId: "orders" };
const summary = {
  destinationConnectionId: "con",
  databaseId: "db",
  destinationContainers: [activity.containerId],
  activities: [activity],
};
const row: CopyJobRow = {
  workspace: { id: "ws", displayName: "Sales" },
  job: { id: "job", displayName: "Daily orders", type: "CopyJob" },
  activity,
  summary,
  connection: { id: "con", displayName: "Sales account", myRole: "Owner", type: "CosmosDB" },
};
const other = { ...row.job, id: "other" };
const onDeleted = jest.fn();
const show = () =>
  render(
    <FluentProvider theme={webLightTheme}>
      <DeleteCopyJobDialog row={row} target={target} onDeleted={onDeleted} onCancel={jest.fn()} />
    </FluentProvider>,
  );
const connectionLabel = "Also delete connection Sales account";
const accessLabel = "Also remove workspace Sales's identity access to this container";
const warning =
  "Data Explorer only checks copy jobs. Pipelines, dataflows or shortcuts may also use this connection or access.";

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(readWorkspaceCopyJobs).mockReset();
  jest.mocked(deleteCopyJob).mockReset();
  jest.mocked(acquireToken).mockResolvedValue("token");
  jest.mocked(readWorkspaceCopyJobs).mockResolvedValue([{ job: row.job, summary }]);
  jest.mocked(getWorkspaceIdentity).mockResolvedValue({ applicationId: "app", servicePrincipalId: "principal" });
  jest.mocked(getRoleAssignmentPermissions).mockResolvedValue({ canCreate: false, canDelete: true });
});

it("offers unchecked options and deletes the job before the selected connection and access", async () => {
  show();
  const confirm = screen.getByRole("button", { name: "Delete" });
  expect(confirm).toBeDisabled();
  expect(screen.getByText("Delete the copy job Daily orders from Fabric? This can't be undone.")).toBeVisible();
  expect(screen.getByRole("progressbar", { name: "Checking related connections and access…" })).toBeVisible();
  const connection = await screen.findByLabelText(connectionLabel);
  const access = screen.getByLabelText(accessLabel);
  expect(connection).not.toBeChecked();
  expect(access).not.toBeChecked();
  expect(screen.getByText(warning)).toBeVisible();
  fireEvent.click(connection);
  fireEvent.click(access);
  fireEvent.click(confirm);
  await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
  expect(deleteCopyJob).toHaveBeenCalledWith("token", "ws", "job", expect.anything());
  expect(deleteConnection).toHaveBeenCalledWith("token", "con", expect.anything());
  expect(removeContainerAccess).toHaveBeenCalledWith("account", "principal", "db", "orders", expect.anything());
  const connectionOrder = jest.mocked(deleteConnection).mock.invocationCallOrder[0];
  expect(jest.mocked(deleteCopyJob).mock.invocationCallOrder[0]).toBeLessThan(connectionOrder);
  expect(connectionOrder).toBeLessThan(jest.mocked(removeContainerAccess).mock.invocationCallOrder[0]);
});

it("hides only the connection option when another job uses that connection, ignoring ID case", async () => {
  jest
    .mocked(readWorkspaceCopyJobs)
    .mockResolvedValue([{ job: other, summary: { ...summary, destinationConnectionId: "CON", databaseId: "other" } }]);
  show();
  expect(await screen.findByLabelText(accessLabel)).toBeInTheDocument();
  expect(screen.queryByLabelText(connectionLabel)).not.toBeInTheDocument();
});

it("hides only the access option when any activity in another job writes to this container", async () => {
  jest.mocked(readWorkspaceCopyJobs).mockResolvedValue([
    {
      job: other,
      summary: {
        ...summary,
        destinationConnectionId: "other",
        destinationContainers: ["elsewhere", activity.containerId],
        activities: [{ ...activity, containerId: "elsewhere" }, activity],
      },
    },
  ]);
  show();
  expect(await screen.findByLabelText(connectionLabel)).toBeInTheDocument();
  expect(screen.queryByLabelText(accessLabel)).not.toBeInTheDocument();
});

it("keeps access for another job writing from a file instead of a source table", async () => {
  jest
    .mocked(readWorkspaceCopyJobs)
    .mockResolvedValue([{ job: other, summary: { ...summary, destinationConnectionId: "other", activities: [] } }]);
  show();
  expect(await screen.findByLabelText(connectionLabel)).toBeInTheDocument();
  expect(screen.queryByLabelText(accessLabel)).not.toBeInTheDocument();
});

it("hides both options when an activity's destination container is unreadable", async () => {
  jest.mocked(readWorkspaceCopyJobs).mockResolvedValue([
    {
      job: other,
      summary: { ...summary, destinationConnectionId: "other", destinationContainers: [undefined], activities: [] },
    },
  ]);
  show();
  const confirm = screen.getByRole("button", { name: "Delete" });
  await waitFor(() => expect(confirm).toBeEnabled());
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
});

it("allows deleting just the job when another job's definition is unreadable", async () => {
  jest.mocked(readWorkspaceCopyJobs).mockResolvedValue([{ job: other }]);
  show();
  const confirm = screen.getByRole("button", { name: "Delete" });
  await waitFor(() => expect(confirm).toBeEnabled());
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  expect(screen.queryByText(warning)).not.toBeInTheDocument();
  fireEvent.click(confirm);
  await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
  expect(deleteCopyJob).toHaveBeenCalledTimes(1);
  expect(deleteConnection).not.toHaveBeenCalled();
  expect(removeContainerAccess).not.toHaveBeenCalled();
});

it("shows a check authentication error and stays open when the copy job cannot be deleted", async () => {
  const error = new FabricAuthenticationRequiredError();
  jest.mocked(readWorkspaceCopyJobs).mockRejectedValueOnce(error);
  jest.mocked(deleteCopyJob).mockRejectedValueOnce(new Error("Job delete failed"));
  show();
  expect(await screen.findByText(error.message)).toBeVisible();
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  const confirm = screen.getByRole("button", { name: "Delete" });
  fireEvent.click(confirm);
  expect(await screen.findByText("Job delete failed")).toBeVisible();
  expect(screen.getByRole("dialog")).toBeVisible();
  expect(confirm).toBeEnabled();
  expect(onDeleted).not.toHaveBeenCalled();
});
