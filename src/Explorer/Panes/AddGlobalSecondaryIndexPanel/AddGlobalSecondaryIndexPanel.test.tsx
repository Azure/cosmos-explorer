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
    const getFirstKey = () => screen.getByPlaceholderText("Required - first partition key e.g., /TenantId");
    const getSecondKey = () => screen.getByPlaceholderText("second partition key e.g., /UserId");
    const queryIdLevel = () => screen.queryByRole("textbox", { name: "Last partition key level, /id (not editable)" });
    const getAddButton = () => screen.getByRole("button", { name: "Add hierarchical partition key" });

    beforeEach(() => {
      jest.spyOn(AddCollectionPanelUtility, "scrollToSection").mockImplementation(() => undefined);
      render(<AddGlobalSecondaryIndexPanel {...props} />);
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it("shows guidance, an empty first key, and a locked /id last level", async () => {
      expect(
        await screen.findByText(
          "Use hierarchical partition keys for global secondary indexes, with /id as the final level.",
        ),
      ).toBeVisible();
      expect(screen.getByRole("link", { name: "Learn more." })).toHaveAttribute(
        "href",
        "https://aka.ms/cosmos-db-gsi-best-practices",
      );
      expect(getFirstKey()).toHaveValue("");
      expect(getFirstKey()).toBeRequired();

      const idLevel = queryIdLevel();
      expect(idLevel).toHaveValue("/id");
      expect(idLevel).toHaveAttribute("readonly");
      expect(within(idLevel.parentElement).queryByRole("button")).not.toBeInTheDocument();
    });

    it("inserts hierarchy levels above the locked /id level", () => {
      fireEvent.change(getFirstKey(), { target: { value: "/TenantId" } });
      fireEvent.click(getAddButton());
      fireEvent.change(getSecondKey(), { target: { value: "/UserId" } });

      expect(getSecondKey().compareDocumentPosition(queryIdLevel()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(getAddButton()).toBeDisabled();

      fireEvent.click(within(getSecondKey().parentElement).getByRole("button", { name: "Delete partition key level" }));
      expect(screen.queryByPlaceholderText("second partition key e.g., /UserId")).not.toBeInTheDocument();
      expect(queryIdLevel()).toHaveValue("/id");
    });

    it("hides hierarchy levels while the legacy hash option is on and restores them when turned off", () => {
      fireEvent.change(getFirstKey(), { target: { value: "/TenantId" } });
      fireEvent.click(getAddButton());
      fireEvent.change(getSecondKey(), { target: { value: "/UserId" } });
      fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
      const legacyHash = screen.getByRole("checkbox", {
        name: "My application uses an older Cosmos .NET or Java SDK version (.NET V1 or Java V2)",
      });

      fireEvent.click(legacyHash);
      expect(screen.queryByPlaceholderText("second partition key e.g., /UserId")).not.toBeInTheDocument();
      expect(queryIdLevel()).not.toBeInTheDocument();

      fireEvent.click(legacyHash);
      expect(getFirstKey()).toHaveValue("/TenantId");
      expect(getSecondKey()).toHaveValue("/UserId");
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
    const getFirstKey = () => screen.getByPlaceholderText("Required - first partition key e.g., /TenantId");
    const submitForm = () => fireEvent.submit(document.getElementById("panelGlobalSecondaryIndex"));
    const getSubmittedPartitionKey = () => jest.mocked(createGlobalSecondaryIndex).mock.calls[0][0].partitionKey;

    beforeEach(() => {
      jest.spyOn(AddCollectionPanelUtility, "scrollToSection").mockImplementation(() => undefined);
      jest.spyOn(props.explorer, "refreshAllDatabases").mockResolvedValue(undefined);
      jest.mocked(createGlobalSecondaryIndex).mockResolvedValue(undefined);
      render(<AddGlobalSecondaryIndexPanel {...props} sourceContainer={sourceContainer} />);
      fireEvent.change(screen.getByPlaceholderText("e.g., indexbyEmailId"), { target: { value: "index1" } });
      fireEvent.change(screen.getByPlaceholderText("SELECT c.email, c.accountId FROM c"), {
        target: { value: "SELECT c.id FROM c" },
      });
      fireEvent.change(getFirstKey(), { target: { value: "/TenantId" } });
    });

    afterEach(() => {
      jest.mocked(createGlobalSecondaryIndex).mockReset();
      jest.restoreAllMocks();
    });

    it("appends /id as the last partition key level", async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add hierarchical partition key" }));
      fireEvent.change(screen.getByPlaceholderText("second partition key e.g., /UserId"), {
        target: { value: "/UserId" },
      });
      submitForm();

      await waitFor(() => expect(createGlobalSecondaryIndex).toHaveBeenCalled());
      expect(getSubmittedPartitionKey()).toEqual({
        paths: ["/TenantId", "/UserId", "/id"],
        kind: "MultiHash",
        version: 2,
      });
    });

    it("keeps hierarchy levels and /id after the legacy hash option is toggled on and off", async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add hierarchical partition key" }));
      fireEvent.change(screen.getByPlaceholderText("second partition key e.g., /UserId"), {
        target: { value: "/UserId" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
      const legacyHash = screen.getByRole("checkbox", {
        name: "My application uses an older Cosmos .NET or Java SDK version (.NET V1 or Java V2)",
      });
      fireEvent.click(legacyHash);
      fireEvent.click(legacyHash);
      submitForm();

      await waitFor(() => expect(createGlobalSecondaryIndex).toHaveBeenCalled());
      expect(getSubmittedPartitionKey()).toEqual({
        paths: ["/TenantId", "/UserId", "/id"],
        kind: "MultiHash",
        version: 2,
      });
    });

    it("submits only the first key as a legacy hash key", async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add hierarchical partition key" }));
      fireEvent.change(screen.getByPlaceholderText("second partition key e.g., /UserId"), {
        target: { value: "/UserId" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
      fireEvent.click(
        screen.getByRole("checkbox", {
          name: "My application uses an older Cosmos .NET or Java SDK version (.NET V1 or Java V2)",
        }),
      );
      submitForm();

      await waitFor(() => expect(createGlobalSecondaryIndex).toHaveBeenCalled());
      expect(getSubmittedPartitionKey()).toEqual({ paths: ["/TenantId"], kind: "Hash", version: undefined });
    });

    it("prepends / when an existing partition key value is replaced", async () => {
      fireEvent.change(getFirstKey(), { target: { value: "TenantId" } });
      fireEvent.click(screen.getByRole("button", { name: "Add hierarchical partition key" }));
      const secondKey = screen.getByPlaceholderText("second partition key e.g., /UserId");
      fireEvent.change(secondKey, { target: { value: "/UserId" } });
      fireEvent.change(secondKey, { target: { value: "SessionId" } });

      expect(getFirstKey()).toHaveValue("/TenantId");
      expect(secondKey).toHaveValue("/SessionId");
      submitForm();

      await waitFor(() => expect(createGlobalSecondaryIndex).toHaveBeenCalled());
      expect(getSubmittedPartitionKey()).toEqual({
        paths: ["/TenantId", "/SessionId", "/id"],
        kind: "MultiHash",
        version: 2,
      });
    });

    it("rejects /id in a level above the locked /id level", async () => {
      fireEvent.change(getFirstKey(), { target: { value: "/id" } });
      submitForm();

      expect(
        await screen.findByText(
          "/id is already added as the last partition key level. Use a different path for the other levels.",
        ),
      ).toBeInTheDocument();
      expect(createGlobalSecondaryIndex).not.toHaveBeenCalled();
    });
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
