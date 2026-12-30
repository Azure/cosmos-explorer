import "@testing-library/jest-dom";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import React from "react";
import { ReverseEtlHomeButton } from "./ReverseEtlHomeButton";

it("selects the only destination and opens its copy jobs tab", async () => {
  const open = jest.fn();
  const database = {
    id: "sales",
    loadContainers: jest.fn().mockResolvedValue([{ id: "orders", open }]),
  };

  render(<ReverseEtlHomeButton databases={[database]} onError={jest.fn()} onCreateContainer={jest.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: /Copy data from Fabric OneLake/ }));
  expect(await screen.findByRole("dialog", { name: "Open OneLake copy jobs" })).toBeVisible();
  await waitFor(() => expect(database.loadContainers).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByRole("button", { name: "Open" })).toBeEnabled());

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
  });
  expect(open).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("offers the full container list and opens the selected destination", async () => {
  const open = jest.fn();
  const containers = Array.from({ length: 51 }, (_, index) => ({
    id: `container-${index}`,
    open: index === 50 ? open : jest.fn(),
  }));
  const database = { id: "sales", loadContainers: jest.fn().mockResolvedValue(containers) };
  render(<ReverseEtlHomeButton databases={[database]} onError={jest.fn()} onCreateContainer={jest.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: /Copy data from Fabric OneLake/ }));
  const list = within(screen.getByRole("listbox", { name: "Container" }));
  fireEvent.click(await list.findByRole("option", { name: "container-50" }));
  expect(list.getAllByRole("option")).toHaveLength(51);
  expect(list.queryByRole("option", { name: "Create new container" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Create new container" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  expect(open).toHaveBeenCalledTimes(1);
});

it("offers to create a container in the selected database even when it is empty", async () => {
  const onCreateContainer = jest.fn().mockResolvedValue(undefined);
  const database = { id: "sales", loadContainers: jest.fn().mockResolvedValue([]) };
  render(<ReverseEtlHomeButton databases={[database]} onError={jest.fn()} onCreateContainer={onCreateContainer} />);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /Copy data from Fabric OneLake/ }));
  });
  expect(screen.getByRole("button", { name: "Open" })).toBeDisabled();
  fireEvent.click(screen.getByRole("link", { name: "Create new container" }));
  expect(onCreateContainer).toHaveBeenCalledWith("sales");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});
