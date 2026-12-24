import "@testing-library/jest-dom";
import { shallow } from "enzyme";
import { AccordionHeader, AccordionItem } from "@fluentui/react-components";
import { Checkbox, SpinButton } from "@fluentui/react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Platform, updateConfigContext } from "ConfigContext";
import React from "react";
import { Keys, t } from "Localization";
import { LocalStorageUtility, StorageKey } from "Shared/StorageUtility";
import { DatabaseAccount } from "../../../Contracts/DataModels";
import { updateUserContext, userContext } from "../../../UserContext";
import { SettingsPane } from "./SettingsPane";

describe("Settings Pane", () => {
  beforeEach(() => {
    updateConfigContext({ platform: Platform.Portal });
    updateUserContext({
      sessionId: "1234-5678",
      apiType: "SQL",
    });
    LocalStorageUtility.removeEntry(StorageKey.QueryControlEnabled);
    LocalStorageUtility.removeEntry(StorageKey.MaxDegreeOfParellism);
    LocalStorageUtility.removeEntry(StorageKey.RUThresholdEnabled);
    LocalStorageUtility.removeEntry(StorageKey.RUThreshold);
  });

  afterEach(() => jest.restoreAllMocks());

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
    expect(queryControls.text()).toContain(t(Keys.panes.settings.queryControlRuLimitDescription));
  });

  it("restores saved choices when RU Limit is turned off and manages them again when turned on", () => {
    LocalStorageUtility.setEntryBoolean(StorageKey.QueryControlEnabled, false);
    LocalStorageUtility.setEntryNumber(StorageKey.MaxDegreeOfParellism, -1);
    render(<SettingsPane explorer={null} />);

    const openControls = () =>
      fireEvent.click(screen.getByRole("button", { name: t(Keys.panes.settings.enhancedQueryControl) }));
    const toggleLimit = () => {
      fireEvent.click(screen.getByRole("button", { name: t(Keys.panes.settings.ruLimit) }));
      fireEvent.click(screen.getByRole("switch", { name: t(Keys.panes.settings.enableRuLimit) }));
    };

    toggleLimit();
    openControls();
    expect(screen.getByRole("checkbox", { name: t(Keys.panes.settings.enableQueryControl) })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: t(Keys.panes.settings.enableQueryControl) })).toBeEnabled();
    expect(screen.getByRole("spinbutton", { name: t(Keys.panes.settings.maxDegreeOfParallelism) })).toHaveValue("-1");
    expect(screen.getByRole("spinbutton", { name: t(Keys.panes.settings.maxDegreeOfParallelism) })).toBeEnabled();

    toggleLimit();
    openControls();
    expect(screen.getByRole("checkbox", { name: t(Keys.panes.settings.enableQueryControl) })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: t(Keys.panes.settings.enableQueryControl) })).toBeDisabled();
    expect(screen.getByRole("spinbutton", { name: t(Keys.panes.settings.maxDegreeOfParallelism) })).toHaveValue("1");
    expect(screen.getByRole("spinbutton", { name: t(Keys.panes.settings.maxDegreeOfParallelism) })).toBeDisabled();
    expect(LocalStorageUtility.getEntryBoolean(StorageKey.QueryControlEnabled)).toBe(false);
    expect(LocalStorageUtility.getEntryNumber(StorageKey.MaxDegreeOfParellism)).toBe(-1);
  });

  it("preserves the user's SDK preferences when saving an enabled RU limit", async () => {
    updateUserContext({
      databaseAccount: {
        name: "test-account",
        properties: { capabilities: [], disableLocalAuth: false },
      } as DatabaseAccount,
      features: { ...userContext.features, enableAadDataPlane: true },
    });
    LocalStorageUtility.setEntryBoolean(StorageKey.QueryControlEnabled, false);
    LocalStorageUtility.setEntryNumber(StorageKey.MaxDegreeOfParellism, 6);
    render(<SettingsPane explorer={null} />);
    const saveBoolean = jest.spyOn(LocalStorageUtility, "setEntryBoolean");
    const saveNumber = jest.spyOn(LocalStorageUtility, "setEntryNumber");
    const saveString = jest.spyOn(LocalStorageUtility, "setEntryString");

    fireEvent.click(screen.getByRole("button", { name: t(Keys.common.apply) }));

    await waitFor(() => expect(saveNumber).toHaveBeenCalledWith(StorageKey.MaxDegreeOfParellism, 6));
    expect(saveString).toHaveBeenCalledWith(StorageKey.QueryControlEnabled, "false");
    expect(saveBoolean).toHaveBeenCalledWith(StorageKey.RUThresholdEnabled, true);
    expect(LocalStorageUtility.getEntryBoolean(StorageKey.QueryControlEnabled)).toBe(false);
    expect(LocalStorageUtility.getEntryNumber(StorageKey.MaxDegreeOfParellism)).toBe(6);
  });

  it("keeps query control editable in the emulator where RU Limit is not exposed", () => {
    updateConfigContext({ platform: Platform.Emulator });
    render(<SettingsPane explorer={null} />);

    fireEvent.click(screen.getByRole("button", { name: t(Keys.panes.settings.enhancedQueryControl) }));

    expect(screen.queryByRole("button", { name: t(Keys.panes.settings.ruLimit) })).not.toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: t(Keys.panes.settings.enableQueryControl) })).toBeEnabled();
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
    expect(screen.getByRole("checkbox", { name: t(Keys.panes.settings.enableQueryControl) })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: t(Keys.panes.settings.enableQueryControl) })).toBeDisabled();
    expect(screen.getByRole("spinbutton", { name: t(Keys.panes.settings.maxDegreeOfParallelism) })).toHaveValue("1");
    expect(screen.getByRole("spinbutton", { name: t(Keys.panes.settings.maxDegreeOfParallelism) })).toBeDisabled();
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
    LocalStorageUtility.setEntryBoolean(StorageKey.RUThresholdEnabled, false);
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
