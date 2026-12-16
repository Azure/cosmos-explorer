import "@testing-library/jest-dom";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { acquireToken, FabricAuthenticationRequiredError } from "Utils/FabricWorkspaces";
import * as api from "Utils/ReverseEtlApi";
import React from "react";
import { ReverseEtlApiChecks } from "./ReverseEtlApiChecks";

// Smoke tests only: this pane is a temporary prototype for trying Fabric APIs.
jest.mock("Common/Logger", () => ({ logError: jest.fn() }));
jest.mock("Utils/MsalUtils", () => ({ getMsalInstance: jest.fn() }));
jest.mock("Utils/FabricWorkspaces", () => ({
  ...jest.requireActual("Utils/FabricWorkspaces"),
  acquireToken: jest.fn(),
}));
jest.mock("Utils/ReverseEtlApi", () => ({
  ...jest.requireActual("Utils/ReverseEtlApi"),
  listConnections: jest.fn(),
}));
jest.mock("Utils/ReverseEtlCosmosAccess", () => ({}));

const destinationProps = { databaseId: "db1", containerId: "orders" };

const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const rowOf = (name: string) => button(name).closest("div")?.parentElement as HTMLElement;

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(acquireToken).mockImplementation(async (resource) => `${resource}-token`);
});

it("starts with only the checks that need no selection enabled", () => {
  render(<ReverseEtlApiChecks isOpen {...destinationProps} />);
  for (const name of ["List workspaces", "List connections", "Create test connection"]) {
    expect(button(name)).toBeEnabled();
  }
  for (const name of ["List items", "Create test copy job", "Create test copy job with definition", "Run now"]) {
    expect(button(name)).toBeDisabled();
  }
});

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
  rerender(<ReverseEtlApiChecks isOpen={false} {...destinationProps} />);
  await waitFor(() => expect(signal.aborted).toBe(true));
  await act(async () => finish([]));
  expect(within(rowOf("List connections")).queryByRole("status")).not.toBeInTheDocument();
});
