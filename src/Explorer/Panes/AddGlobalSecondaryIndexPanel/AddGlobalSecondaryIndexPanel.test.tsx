import "@testing-library/jest-dom";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { Capability, DatabaseAccount } from "Contracts/DataModels";
import { shallow, ShallowWrapper } from "enzyme";
import Explorer from "Explorer/Explorer";
import * as AddCollectionPanelUtility from "Explorer/Panes/AddCollectionPanel/AddCollectionPanelUtility";
import {
  AddGlobalSecondaryIndexPanel,
  AddGlobalSecondaryIndexPanelProps,
} from "Explorer/Panes/AddGlobalSecondaryIndexPanel/AddGlobalSecondaryIndexPanel";
import { hasDuplicateIdPartitionKeyLevel } from "Explorer/Panes/AddGlobalSecondaryIndexPanel/Components/PartitionKeyComponent";
import React, { Component } from "react";
import { updateUserContext, userContext } from "UserContext";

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
    const getFirstKey = () => screen.getByPlaceholderText("Required - first partition key e.g., /TenantId");
    const getSecondKey = () => screen.getByPlaceholderText("second partition key e.g., /UserId");
    const queryIdLevel = () => screen.queryByRole("textbox", { name: idLevelName });
    const getAddButton = () => screen.getByRole("button", { name: "Add hierarchical partition key" });
    const getDeleteButton = (input: HTMLElement) => within(input.parentElement).getByRole("button");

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

    it("adds a locked /id last level when the first key is edited and removes it when /id is restored", () => {
      fireEvent.change(getFirstKey(), { target: { value: "/TenantId" } });

      const idLevel = queryIdLevel();
      expect(getFirstKey()).toHaveValue("/TenantId");
      expect(idLevel).toHaveValue("/id");
      expect(idLevel).toBeDisabled();
      expect(within(idLevel.parentElement).queryByRole("button")).not.toBeInTheDocument();

      fireEvent.change(getFirstKey(), { target: { value: "/id" } });
      expect(queryIdLevel()).not.toBeInTheDocument();
    });

    it("adds a locked /id last level when the first key is deleted", () => {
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
  });

  it.each([
    { partitionKey: "/id", subPartitionKeys: [], expected: false },
    { partitionKey: "/TenantId", subPartitionKeys: ["/id"], expected: false },
    { partitionKey: "/TenantId", subPartitionKeys: ["/UserId", "/id"], expected: false },
    { partitionKey: " /id ", subPartitionKeys: ["/UserId", "/id"], expected: true },
    { partitionKey: "/TenantId", subPartitionKeys: ["/id", "/id"], expected: true },
  ])("detects a duplicate /id hierarchy level: %j", ({ partitionKey, subPartitionKeys, expected }) => {
    expect(hasDuplicateIdPartitionKeyLevel(partitionKey, subPartitionKeys)).toBe(expected);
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
