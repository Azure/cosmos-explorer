import { act, render } from "@testing-library/react";
import { queryDocuments } from "Common/dataAccess/queryDocuments";
import { Platform, updateConfigContext } from "ConfigContext";
import { useCommandBar } from "Explorer/Menus/CommandBar/CommandBarComponentAdapter";
import { QueryResultSection } from "Explorer/Tabs/QueryTab/QueryResultSection";
import { IQueryTabComponentProps, QueryTabComponent } from "Explorer/Tabs/QueryTab/QueryTabComponent";
import { Keys, t } from "Localization";
import { LocalStorageUtility, StorageKey } from "Shared/StorageUtility";
import { updateUserContext } from "UserContext";
import React from "react";

jest.mock("Explorer/Controls/Editor/EditorReact");
jest.mock("Common/dataAccess/queryDocuments");
jest.mock("Explorer/Tabs/QueryTab/QueryResultSection", () => ({
  QueryResultSection: jest.fn(() => null),
}));

jest.mock("Shared/AppStatePersistenceUtility", () => ({
  loadState: jest.fn(),
  AppStateComponentNames: {},
  readSubComponentState: jest.fn(),
}));

describe("QueryTabComponent", () => {
  afterEach(() => {
    jest.clearAllMocks();
    jest.useRealTimers();
  });

  it("should render without crashing", () => {
    const propsMock: Readonly<IQueryTabComponentProps> = {
      collection: { databaseId: "testDb", id: () => "testContainer" },
      onTabAccessor: () => jest.fn(),
      isExecutionError: false,
      tabId: "mockTabId",
      tabsBaseInstance: {
        updateNavbarWithTabsButtons: () => jest.fn(),
      },
    } as unknown as IQueryTabComponentProps;

    const { container } = render(<QueryTabComponent {...propsMock} />);
    expect(container).toBeTruthy();
  });

  it("enforces the captured policy on Run and Load more, then applies changed settings on a new Run", async () => {
    jest.useFakeTimers();
    updateConfigContext({ platform: Platform.Portal });
    updateUserContext({ apiType: "SQL" });
    LocalStorageUtility.setEntryBoolean(StorageKey.QueryTimeoutEnabled, false);
    LocalStorageUtility.setEntryBoolean(StorageKey.RUThresholdEnabled, true);
    LocalStorageUtility.setEntryNumber(StorageKey.RUThreshold, 5);
    LocalStorageUtility.setEntryBoolean(StorageKey.QueryControlEnabled, false);
    LocalStorageUtility.setEntryNumber(StorageKey.MaxDegreeOfParellism, 6);
    const fetchNext = jest
      .fn()
      .mockResolvedValueOnce({ resources: [], requestCharge: 5, hasMoreResults: true })
      .mockResolvedValueOnce({ resources: [], requestCharge: 5, hasMoreResults: true })
      .mockResolvedValueOnce({ resources: [{ id: "result" }], requestCharge: 20, hasMoreResults: false });
    jest.mocked(queryDocuments).mockReturnValue({ fetchNext } as unknown as ReturnType<typeof queryDocuments>);

    render(
      <QueryTabComponent
        {...({
          collection: { databaseId: "testDb", id: () => "testContainer" },
          onTabAccessor: jest.fn(),
          isExecutionError: false,
          tabId: "test-query",
          onUpdatePersistedState: jest.fn(),
          tabsBaseInstance: {
            updateNavbarWithTabsButtons: jest.fn(),
            isExecutionError: jest.fn(),
            isExecutionWarning: jest.fn(),
            isExecuting: jest.fn(),
          },
        } as unknown as IQueryTabComponentProps)}
      />,
    );

    const runQuery = async () => {
      const buttons = useCommandBar.getState().contextButtons;
      const execute = buttons.find((button) => button.commandButtonLabel === t(Keys.tabs.query.executeQuery));
      await act(async () => {
        execute.onCommandClick(new KeyboardEvent("keydown", { key: "F5" }));
        jest.advanceTimersByTime(100);
      });
    };
    const resultProps = () => jest.mocked(QueryResultSection).mock.calls.slice(-1)[0][0];

    await runQuery();
    expect(queryDocuments).toHaveBeenCalledWith(
      "testDb",
      "testContainer",
      "SELECT * FROM c",
      expect.objectContaining({ enableQueryControl: true, maxDegreeOfParallelism: 1, bufferItems: false }),
    );
    expect(fetchNext).toHaveBeenCalledTimes(1);
    expect(resultProps().queryResults.ruThresholdContext).toEqual({ limit: 5, queryControlEnabled: true });

    LocalStorageUtility.setEntryBoolean(StorageKey.RUThresholdEnabled, false);
    await act(async () => {
      await resultProps().executeQueryDocumentsPage(0);
    });
    expect(queryDocuments).toHaveBeenCalledTimes(1);
    expect(fetchNext).toHaveBeenCalledTimes(2);
    expect(resultProps().queryResults.requestCharge).toBe(5);
    expect(resultProps().queryResults.ruThresholdExceeded).toBe(true);

    await runQuery();
    expect(queryDocuments).toHaveBeenCalledTimes(2);
    expect(queryDocuments).toHaveBeenLastCalledWith(
      "testDb",
      "testContainer",
      "SELECT * FROM c",
      expect.objectContaining({ enableQueryControl: false, maxDegreeOfParallelism: 6 }),
    );
    expect(resultProps().queryResults.ruThresholdExceeded).toBeUndefined();
  });
});
