import "@testing-library/jest-dom";
import { shallow } from "enzyme";
import { AccordionHeader, AccordionItem } from "@fluentui/react-components";
import { Checkbox, SpinButton } from "@fluentui/react";
import { fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { Keys, t } from "Localization";
import { LocalStorageUtility, StorageKey } from "Shared/StorageUtility";
import { DatabaseAccount } from "../../../Contracts/DataModels";
import { updateUserContext } from "../../../UserContext";
import { SettingsPane } from "./SettingsPane";

describe("Settings Pane", () => {
  beforeEach(() => {
    updateUserContext({
      sessionId: "1234-5678",
      apiType: "SQL",
    });
    LocalStorageUtility.removeEntry(StorageKey.QueryControlEnabled);
    LocalStorageUtility.removeEntry(StorageKey.MaxDegreeOfParellism);
    LocalStorageUtility.removeEntry(StorageKey.RUThresholdEnabled);
    LocalStorageUtility.removeEntry(StorageKey.RUThreshold);
  });

  it("should render Default properly", () => {
    const wrapper = shallow(<SettingsPane explorer={null} />);
    expect(wrapper).toMatchSnapshot();
  });

  it("should render Gremlin properly", () => {
    updateUserContext({
      databaseAccount: {
        properties: {
          capabilities: [{ name: "EnableGremlin" }],
        },
      } as DatabaseAccount,
    });
    const wrapper = shallow(<SettingsPane explorer={null} />);
    expect(wrapper).toMatchSnapshot();
  });

  it("groups query control and parallelism in one settings section for SQL", () => {
    const wrapper = shallow(<SettingsPane explorer={null} />);
    const queryControls = wrapper
      .find(AccordionItem)
      .filterWhere((item) => item.prop("value") === "enhanced-query-control");

    expect(queryControls).toHaveLength(1);
    expect(queryControls.find(AccordionHeader).text()).toBe(t(Keys.panes.settings.enhancedQueryControl));
    expect(queryControls.find(Checkbox)).toHaveLength(1);
    expect(queryControls.find(SpinButton)).toHaveLength(1);
    expect(queryControls.text()).toContain(t(Keys.panes.settings.queryControlDisabledDescription));
    expect(t(Keys.panes.settings.queryControlDisabledDescription)).toContain("lower Max degree of parallelism");
    expect(t(Keys.panes.settings.queryControlDisabledDescription)).toContain("single partition response");
  });

  it("opens and focuses Enhanced query control from the RU Limit link", () => {
    render(<SettingsPane explorer={null} />);
    const ruLimit = screen.getByRole("button", { name: t(Keys.panes.settings.ruLimit) });
    const target = screen.getByRole("button", { name: t(Keys.panes.settings.enhancedQueryControl) });

    fireEvent.click(ruLimit);
    fireEvent.click(screen.getByRole("link", { name: t(Keys.panes.settings.enhancedQueryControl) }));

    expect(target).toHaveAttribute("aria-expanded", "true");
    expect(target).toHaveFocus();
    expect(ruLimit).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("checkbox", { name: t(Keys.panes.settings.enableQueryControl) })).not.toBeChecked();
  });

  it("keeps the shared parallelism section available to non-SQL APIs", () => {
    updateUserContext({ apiType: "Mongo" });
    const wrapper = shallow(<SettingsPane explorer={null} />);
    const queryControls = wrapper
      .find(AccordionItem)
      .filterWhere((item) => item.prop("value") === "enhanced-query-control");

    expect(queryControls).toHaveLength(1);
    expect(queryControls.find(AccordionHeader).text()).toBe(t(Keys.panes.settings.maxDegreeOfParallelism));
    expect(queryControls.find(Checkbox)).toHaveLength(0);
    expect(queryControls.find(SpinButton)).toHaveLength(1);
  });

  it("shows descriptions that match query control and parallelism settings", () => {
    LocalStorageUtility.setEntryBoolean(StorageKey.QueryControlEnabled, true);
    LocalStorageUtility.setEntryNumber(StorageKey.MaxDegreeOfParellism, -1);
    const wrapper = shallow(<SettingsPane explorer={null} />);
    const queryControls = wrapper
      .find(AccordionItem)
      .filterWhere((item) => item.prop("value") === "enhanced-query-control");

    expect(queryControls.text()).toContain(t(Keys.panes.settings.queryControlEnabledDescription));
    expect(queryControls.text()).toContain(t(Keys.panes.settings.maxDegreeOfParallelismUnlimitedDescription));
    expect(queryControls.text()).not.toContain(t(Keys.panes.settings.queryControlDisabledDescription));
  });
});
