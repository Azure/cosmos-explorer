import "@testing-library/jest-dom";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { logError } from "Common/Logger";
import {
  acquireFabricToken,
  FabricAuthenticationRequiredError,
  FabricWorkspace,
  listFabricWorkspaces,
} from "Utils/FabricWorkspaces";
import { useSidePanel } from "hooks/useSidePanel";
import React from "react";
import { ReverseEtlPanel } from "./ReverseEtlPanel";

jest.mock("Common/Logger", () => ({ logError: jest.fn() }));
jest.mock("Utils/MsalUtils", () => ({ getMsalInstance: jest.fn() }));
jest.mock("Utils/FabricWorkspaces", () => ({
  ...jest.requireActual("Utils/FabricWorkspaces"),
  acquireFabricToken: jest.fn(),
  listFabricWorkspaces: jest.fn(),
}));

const renderPanel = () => render(<ReverseEtlPanel databaseId="database" containerId="container" />);

beforeEach(() => {
  jest.clearAllMocks();
  useSidePanel.setState({ isOpen: true });
  jest.mocked(acquireFabricToken).mockResolvedValue("fabric-test-token");
  jest.mocked(listFabricWorkspaces).mockResolvedValue([{ id: "workspace-id", displayName: "Marketing" }]);
});

it("shows the source and fetch/close buttons without fetching automatically", () => {
  renderPanel();
  expect(screen.getByText("Source: database / container")).toBeVisible();
  expect(screen.getByRole("button", { name: "Fetch Fabric workspaces" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Close" })).toBeEnabled();
  expect(acquireFabricToken).not.toHaveBeenCalled();
});

it("fetches and displays workspace names and IDs", async () => {
  renderPanel();
  fireEvent.click(screen.getByRole("button", { name: "Fetch Fabric workspaces" }));
  expect(await screen.findByText("Marketing")).toBeVisible();
  expect(screen.getByText("workspace-id")).toBeVisible();
  expect(screen.getByRole("list", { name: "Fabric workspaces" })).toBeVisible();
  expect(acquireFabricToken).toHaveBeenCalledWith(false);
  expect(listFabricWorkspaces).toHaveBeenCalledWith("fabric-test-token", expect.any(AbortSignal));
});

it("disables fetch while loading but keeps Close available", async () => {
  let finish: (workspaces: FabricWorkspace[]) => void = () => {
    throw new Error("Request not started");
  };
  jest.mocked(listFabricWorkspaces).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  renderPanel();
  const button = screen.getByRole("button", { name: "Fetch Fabric workspaces" });
  fireEvent.click(button);
  await waitFor(() => expect(listFabricWorkspaces).toHaveBeenCalledTimes(1));
  expect(button).toBeDisabled();
  expect(screen.getByText("Fetching Fabric workspaces...")).toBeVisible();
  expect(screen.getByRole("button", { name: "Close" })).toBeEnabled();
  fireEvent.click(button);
  expect(listFabricWorkspaces).toHaveBeenCalledTimes(1);
  await act(async () => finish([]));
  expect(await screen.findByText("No Fabric workspaces are available in your current tenant.")).toBeVisible();
  expect(button).toBeEnabled();
});

it("offers explicit Fabric authorization when silent SSO requires interaction", async () => {
  jest.mocked(acquireFabricToken).mockRejectedValueOnce(new FabricAuthenticationRequiredError());
  renderPanel();
  fireEvent.click(screen.getByRole("button", { name: "Fetch Fabric workspaces" }));
  const authorize = await screen.findByRole("button", { name: "Authorize Fabric" });
  expect(listFabricWorkspaces).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toHaveTextContent("authorization requires interaction");
  fireEvent.click(authorize);
  expect(await screen.findByText("Marketing")).toBeVisible();
  expect(acquireFabricToken).toHaveBeenLastCalledWith(true);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("shows and logs failures, and lets the user retry", async () => {
  jest.mocked(listFabricWorkspaces).mockRejectedValueOnce(new Error("Service unavailable"));
  renderPanel();
  fireEvent.click(screen.getByRole("button", { name: "Fetch Fabric workspaces" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Service unavailable");
  expect(logError).toHaveBeenCalledWith(expect.stringContaining("Service unavailable"), "ReverseEtlPanel");
  expect(screen.queryByRole("button", { name: "Authorize Fabric" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Fetch Fabric workspaces" }));
  expect(await screen.findByText("Marketing")).toBeVisible();
});

it("aborts in-flight requests when closed and ignores late results", async () => {
  let finish: (workspaces: FabricWorkspace[]) => void = () => {
    throw new Error("Request not started");
  };
  jest.mocked(listFabricWorkspaces).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  renderPanel();
  fireEvent.click(screen.getByRole("button", { name: "Fetch Fabric workspaces" }));
  await waitFor(() => expect(listFabricWorkspaces).toHaveBeenCalledTimes(1));
  const signal = jest.mocked(listFabricWorkspaces).mock.calls[0][1];
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(useSidePanel.getState().isOpen).toBe(false);
  expect(signal.aborted).toBe(true);
  await act(async () => finish([{ id: "late", displayName: "Late result" }]));
  expect(screen.queryByText("Late result")).not.toBeInTheDocument();
  expect(logError).not.toHaveBeenCalled();
});

it("does not fetch after token acquisition finishes on an unmounted pane", async () => {
  let finish: (token: string) => void = () => {
    throw new Error("Request not started");
  };
  jest.mocked(acquireFabricToken).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const { unmount } = renderPanel();
  fireEvent.click(screen.getByRole("button", { name: "Fetch Fabric workspaces" }));
  unmount();
  await act(async () => finish("token"));
  expect(listFabricWorkspaces).not.toHaveBeenCalled();
});
