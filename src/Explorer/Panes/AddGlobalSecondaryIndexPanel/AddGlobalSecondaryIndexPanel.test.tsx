import "@testing-library/jest-dom";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createGlobalSecondaryIndex } from "Common/dataAccess/createMaterializedView";
import { Capability, DatabaseAccount } from "Contracts/DataModels";
import { Collection } from "Contracts/ViewModels";
import { shallow, ShallowWrapper } from "enzyme";
import Explorer from "Explorer/Explorer";
import * as AddCollectionPanelUtility from "Explorer/Panes/AddCollectionPanel/AddCollectionPanelUtility";
import {
  AddGlobalSecondaryIndexPanel,
  AddGlobalSecondaryIndexPanelProps,
} from "Explorer/Panes/AddGlobalSecondaryIndexPanel/AddGlobalSecondaryIndexPanel";
import {
  getGlobalSecondaryIndexPartitionKeyPaths,
  hasDuplicateIdPartitionKeyLevel,
} from "Explorer/Panes/AddGlobalSecondaryIndexPanel/Components/PartitionKeyComponent";
import React, { Component } from "react";
import { updateUserContext, userContext } from "UserContext";

jest.mock("Common/dataAccess/createMaterializedView");

const props: AddGlobalSecondaryIndexPanelProps = {
  explorer: new Explorer(),
};

describe("AddGlobalSecondaryIndexPanel", () => {
  it("render default panel", () => {
    const wrapper: ShallowWrapper<AddGlobalSecondaryIndexPanelProps, object, Component> = shallow(
      <AddGlobalSecondaryIndexPanel {...props} />,
    );
    expect(wrapper).toMatchSnapshot();
  });

  it("should render form", () => {
    const wrapper: ShallowWrapper<AddGlobalSecondaryIndexPanelProps, object, Component> = shallow(
      <AddGlobalSecondaryIndexPanel {...props} />,
    );
    const form = wrapper.find("form").first();
    expect(form).toBeDefined();
  });

  describe("partition key", () => {
    const idLevelName = "Last partition key level, /id (not editable)";
    const deleteLevelName = "Delete partition key level";
    const getFirstKey = () => screen.getByPlaceholderText("Required - first partition key e.g., /TenantId");
    const getSecondKey = () => screen.getByPlaceholderText("second partition key e.g., /UserId");
    const queryIdLevel = () => screen.queryByRole("textbox", { name: idLevelName });
    const getAddButton = () => screen.getByRole("button", { name: "Add hierarchical partition key" });
    const getDeleteButton = (input: HTMLElement) =>
      within(input.parentElement).getByRole("button", { name: deleteLevelName });

    beforeEach(() => {
      jest.spyOn(AddCollectionPanelUtility, "scrollToSection").mockImplementation(() => undefined);
      render(<AddGlobalSecondaryIndexPanel {...props} />);
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it("shows guidance and defaults to a single editable /id key", async () => {
      expect(
        await screen.findByText(
          "Use hierarchical partition keys for global secondary indexes, with /id as the final level.",
        ),
      ).toBeVisible();
      expect(screen.getByRole("link", { name: "Learn more." })).toHaveAttribute(
        "href",
        "https://aka.ms/cosmos-db-gsi-best-practices",
      );
      expect(getFirstKey()).toHaveValue("/id");
      expect(getFirstKey()).toBeEnabled();
      expect(getDeleteButton(getFirstKey())).toBeEnabled();
      expect(queryIdLevel()).not.toBeInTheDocument();
    });

    it("adds a read-only /id last level when the first key is edited and removes it when /id is restored", () => {
      fireEvent.change(getFirstKey(), { target: { value: "/TenantId" } });

      const idLevel = queryIdLevel();
      expect(getFirstKey()).toHaveValue("/TenantId");
      expect(idLevel).toHaveValue("/id");
      expect(idLevel).toHaveAttribute("readonly");
      expect(idLevel).toBeEnabled();
      expect(within(idLevel.parentElement).queryByRole("button")).not.toBeInTheDocument();

      fireEvent.change(getFirstKey(), { target: { value: "/id" } });
      expect(queryIdLevel()).not.toBeInTheDocument();
    });

    it("adds a read-only /id last level when the first key is deleted", () => {
      fireEvent.click(getDeleteButton(getFirstKey()));

      expect(getFirstKey()).toHaveValue("");
      expect(getFirstKey()).toBeRequired();
      expect(queryIdLevel()).toHaveValue("/id");
    });

    it("inserts hierarchy levels above /id and reverts to a single /id key when user levels are removed", () => {
      fireEvent.click(getAddButton());
      expect(getFirstKey()).toHaveValue("");
      expect(queryIdLevel()).toHaveValue("/id");

      fireEvent.change(getFirstKey(), { target: { value: "/TenantId" } });
      fireEvent.click(getAddButton());
      fireEvent.change(getSecondKey(), { target: { value: "/UserId" } });
      expect(getSecondKey().compareDocumentPosition(queryIdLevel()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(getAddButton()).toBeDisabled();

      fireEvent.click(getDeleteButton(getFirstKey()));
      expect(getFirstKey()).toHaveValue("/UserId");
      expect(screen.queryByPlaceholderText("second partition key e.g., /UserId")).not.toBeInTheDocument();
      expect(queryIdLevel()).toHaveValue("/id");

      fireEvent.click(getDeleteButton(getFirstKey()));
      expect(getFirstKey()).toHaveValue("/id");
      expect(queryIdLevel()).not.toBeInTheDocument();
    });

    it("restores the /id last level after toggling the legacy hash option off", () => {
      fireEvent.change(getFirstKey(), { target: { value: "/TenantId" } });
      fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
      const legacyHash = screen.getByRole("checkbox", {
        name: "My application uses an older Cosmos .NET or Java SDK version (.NET V1 or Java V2)",
      });

      fireEvent.click(legacyHash);
      expect(queryIdLevel()).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Add hierarchical partition key" })).not.toBeInTheDocument();

      fireEvent.click(legacyHash);
      expect(getFirstKey()).toHaveValue("/TenantId");
      expect(queryIdLevel()).toHaveValue("/id");
    });
  });

  describe("submit", () => {
    const sourceContainer = {
      id: () => "source",
      rid: "source-rid",
      databaseId: "db",
      getDatabase: () => ({ offer: () => ({}) }),
    } as unknown as Collection;

    beforeEach(() => {
      jest.spyOn(AddCollectionPanelUtility, "scrollToSection").mockImplementation(() => undefined);
      jest.spyOn(props.explorer, "refreshAllDatabases").mockResolvedValue(undefined);
      jest.mocked(createGlobalSecondaryIndex).mockResolvedValue(undefined);
      render(<AddGlobalSecondaryIndexPanel {...props} sourceContainer={sourceContainer} />);
      fireEvent.change(screen.getByPlaceholderText("e.g., indexbyEmailId"), { target: { value: "index1" } });
      fireEvent.change(screen.getByPlaceholderText("SELECT c.email, c.accountId FROM c"), {
        target: { value: "SELECT c.id FROM c" },
      });
    });

    afterEach(() => {
      jest.mocked(createGlobalSecondaryIndex).mockReset();
      jest.restoreAllMocks();
    });

    const submitForm = () => fireEvent.submit(document.getElementById("panelGlobalSecondaryIndex"));
    const getFirstKey = () => screen.getByPlaceholderText("Required - first partition key e.g., /TenantId");

    it("creates a single /id partition key by default", async () => {
      submitForm();

      await waitFor(() => expect(createGlobalSecondaryIndex).toHaveBeenCalled());
      expect(jest.mocked(createGlobalSecondaryIndex).mock.calls[0][0].partitionKey).toEqual({
        paths: ["/id"],
        kind: "Hash",
        version: 2,
      });
    });

    it("appends /id as the last hierarchical partition key level", async () => {
      fireEvent.change(getFirstKey(), { target: { value: "/TenantId" } });
      fireEvent.click(screen.getByRole("button", { name: "Add hierarchical partition key" }));
      fireEvent.change(screen.getByPlaceholderText("second partition key e.g., /UserId"), {
        target: { value: "/UserId" },
      });
      submitForm();

      await waitFor(() => expect(createGlobalSecondaryIndex).toHaveBeenCalled());
      expect(jest.mocked(createGlobalSecondaryIndex).mock.calls[0][0].partitionKey).toEqual({
        paths: ["/TenantId", "/UserId", "/id"],
        kind: "MultiHash",
        version: 2,
      });
    });

    it("rejects /id in a level above the locked /id level", async () => {
      fireEvent.change(getFirstKey(), { target: { value: "/TenantId" } });
      fireEvent.click(screen.getByRole("button", { name: "Add hierarchical partition key" }));
      fireEvent.change(screen.getByPlaceholderText("second partition key e.g., /UserId"), {
        target: { value: "/id" },
      });
      submitForm();

      expect(
        await screen.findByText(
          "/id is already added as the last partition key level. Use a different path for the other levels.",
        ),
      ).toBeInTheDocument();
      expect(createGlobalSecondaryIndex).not.toHaveBeenCalled();
    });
  });

  it.each([
    { partitionKey: "/id", subPartitionKeys: [], useHashV1: false, expected: ["/id"] },
    { partitionKey: "", subPartitionKeys: [], useHashV1: false, expected: ["", "/id"] },
    {
      partitionKey: " /TenantId ",
      subPartitionKeys: [" /UserId "],
      useHashV1: false,
      expected: ["/TenantId", "/UserId", "/id"],
    },
    { partitionKey: "/TenantId", subPartitionKeys: [], useHashV1: true, expected: ["/TenantId"] },
  ])("builds partition key paths: %j", ({ partitionKey, subPartitionKeys, useHashV1, expected }) => {
    expect(getGlobalSecondaryIndexPartitionKeyPaths(partitionKey, subPartitionKeys, useHashV1)).toEqual(expected);
  });

  it.each([
    { paths: ["/id"], expected: false },
    { paths: ["/TenantId", "/id"], expected: false },
    { paths: [" /id ", "/id"], expected: true },
    { paths: ["/TenantId", "/id", "/id"], expected: true },
  ])("detects a duplicate /id partition key level: %j", ({ paths, expected }) => {
    expect(hasDuplicateIdPartitionKeyLevel(paths)).toBe(expected);
  });

  describe("analytical store visibility", () => {
    const originalContext = { databaseAccount: userContext.databaseAccount, apiType: userContext.apiType };
    const account: DatabaseAccount = {
      id: "account",
      name: "account",
      location: "East US",
      type: "Microsoft.DocumentDB/databaseAccounts",
      kind: "GlobalDocumentDB",
      properties: {},
    };
    const legacyCapabilities: Capability[] = [{ name: "EnableStorageAnalytics", description: "" }];

    beforeEach(() => {
      jest.spyOn(AddCollectionPanelUtility, "scrollToSection").mockImplementation(() => undefined);
    });

    afterEach(() => {
      updateUserContext(originalContext);
      jest.restoreAllMocks();
    });

    it("hides analytical store controls when Synapse Link is not enabled", () => {
      updateUserContext({ databaseAccount: { ...account, properties: { enableAnalyticalStorage: false } } });
      render(<AddGlobalSecondaryIndexPanel {...props} />);

      expect(screen.queryByRole("radio", { name: /analytical store/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Enable.*Synapse Link/i })).not.toBeInTheDocument();
    });

    it.each([
      { enableAnalyticalStorage: true, capabilities: [] },
      { enableAnalyticalStorage: false, capabilities: legacyCapabilities },
    ])("preserves analytical store controls for already-enabled accounts: %j", (properties) => {
      updateUserContext({ databaseAccount: { ...account, properties } });
      render(<AddGlobalSecondaryIndexPanel {...props} />);

      const enableRadio = screen.getByRole("radio", { name: "Enable analytical store" });
      expect(enableRadio).toBeEnabled();
      fireEvent.click(enableRadio);
      expect(enableRadio).toBeChecked();
      fireEvent.click(screen.getByRole("radio", { name: "Disable analytical store" }));
      expect(enableRadio).not.toBeChecked();
      expect(screen.queryByRole("button", { name: /Enable.*Synapse Link/i })).not.toBeInTheDocument();
    });
  });
});
