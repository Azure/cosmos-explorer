import "@testing-library/jest-dom";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { ReverseEtlHomeButton } from "./ReverseEtlHomeButton";

it("selects the only destination and opens its copy jobs tab", async () => {
  const open = jest.fn();
  const database = {
    id: "sales",
    loadContainers: jest.fn().mockResolvedValue([{ id: "orders", open }]),
  };

  render(<ReverseEtlHomeButton databases={[database]} onError={jest.fn()} />);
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
