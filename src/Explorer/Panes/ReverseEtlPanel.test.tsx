import "@testing-library/jest-dom";
import { fireEvent, render, screen } from "@testing-library/react";
import { clearTestToken } from "Utils/FabricWorkspaces";
import { useSidePanel } from "hooks/useSidePanel";
import React from "react";
import { ReverseEtlPanel } from "./ReverseEtlPanel";

jest.mock("Common/Logger", () => ({ logError: jest.fn() }));
jest.mock("Utils/MsalUtils", () => ({ getMsalInstance: jest.fn() }));

const originalNodeEnv = process.env.NODE_ENV;
const base64Url = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const jwt = (claims: object) => `${base64Url({ alg: "none" })}.${base64Url(claims)}.signature`;
const inOneHour = () => Math.floor(Date.now() / 1000) + 3600;
const renderPanel = () => render(<ReverseEtlPanel databaseId="database" containerId="container" />);

beforeEach(() => {
  useSidePanel.setState({ isOpen: true });
});

afterEach(() => {
  clearTestToken("fabric");
  clearTestToken("storage");
  process.env.NODE_ENV = originalNodeEnv;
});

it("shows the destination, the API checks and a Close button", () => {
  renderPanel();
  expect(screen.getByText("Destination: database / container")).toBeVisible();
  expect(screen.getByRole("region", { name: "API checks" })).toBeVisible();
  expect(screen.getByRole("button", { name: "List workspaces" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(useSidePanel.getState().isOpen).toBe(false);
});

it("does not offer test tokens outside development builds", () => {
  renderPanel();
  expect(screen.queryByRole("region", { name: "Development: test tokens" })).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Fabric API token")).not.toBeInTheDocument();
});

it("accepts a test token per resource, shows that it is in use, and can clear it", () => {
  process.env.NODE_ENV = "development";
  renderPanel();
  expect(screen.getByText(/--resource https:\/\/api\.fabric\.microsoft\.com/)).toBeVisible();
  expect(screen.getByText(/--resource https:\/\/storage\.azure\.com/)).toBeVisible();
  const fabric = screen.getByLabelText("Fabric API token");
  expect(fabric).toHaveAttribute("type", "password");

  fireEvent.change(fabric, { target: { value: jwt({ aud: "https://api.fabric.microsoft.com", exp: inOneHour() }) } });
  fireEvent.click(screen.getAllByRole("button", { name: "Use token" })[0]);
  expect(screen.getByText(/Fabric API token: test token in use until/)).toBeVisible();
  expect(screen.queryByLabelText("Fabric API token")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Storage (OneLake) token")).toHaveValue("");

  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  expect(screen.getByLabelText("Fabric API token")).toHaveValue("");
  expect(screen.queryByText(/test token in use/)).not.toBeInTheDocument();
});

it("explains why a token was rejected and clears the field", () => {
  process.env.NODE_ENV = "development";
  renderPanel();
  const storage = screen.getByLabelText("Storage (OneLake) token");
  fireEvent.change(storage, { target: { value: jwt({ aud: "https://api.fabric.microsoft.com", exp: inOneHour() }) } });
  fireEvent.click(screen.getAllByRole("button", { name: "Use token" })[1]);
  expect(
    screen.getByText("This token's audience is https://api.fabric.microsoft.com, not https://storage.azure.com."),
  ).toBeVisible();
  expect(storage).toHaveValue("");
});
