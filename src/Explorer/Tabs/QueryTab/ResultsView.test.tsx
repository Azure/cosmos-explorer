import "@testing-library/jest-dom";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryResults } from "Contracts/ViewModels";
import { IndexAdvisorTab, ResultsView } from "Explorer/Tabs/QueryTab/ResultsView";
import React from "react";

const mockReplace = jest.fn();
const mockQuery = jest.fn();
const mockFetchAll = jest.fn();
const mockFetchNext = jest.fn();
const mockRead = jest.fn();
const mockLogConsoleProgress = jest.fn();
const mockHandleError = jest.fn();
const mockGetQueryExecutionSettings = jest.fn();

jest.mock("Explorer/Controls/Editor/EditorReact", () => ({
  EditorReact: () => null,
}));

jest.mock("Utils/QueryUtils", () => ({
  ...jest.requireActual("Utils/QueryUtils"),
  getQueryExecutionSettings: () => mockGetQueryExecutionSettings(),
}));

const indexMetricsResponse = {
  UtilizedIndexes: {
    SingleIndexes: [{ IndexSpec: "/foo/?", IndexImpactScore: "High" }],
    CompositeIndexes: [{ IndexSpecs: ["/baz/? DESC", "/qux/? ASC"], IndexImpactScore: "Low" }],
  },
  PotentialIndexes: {
    SingleIndexes: [{ IndexSpec: "/bar/?", IndexImpactScore: "Medium" }],
    CompositeIndexes: [] as Array<{ IndexSpecs: string[]; IndexImpactScore?: string }>,
  },
};

const mockQueryResults: QueryResults = {
  documents: [] as unknown[],
  hasMoreResults: false,
  itemCount: 0,
  firstItemIndex: 0,
  lastItemIndex: 0,
  requestCharge: 0,
  activityId: "test-activity-id",
};

mockRead.mockResolvedValue({
  resource: {
    indexingPolicy: {
      automatic: true,
      indexingMode: "consistent",
      includedPaths: [{ path: "/*" }, { path: "/foo/?" }],
      excludedPaths: [],
    },
    partitionKey: "pk",
  },
});

mockReplace.mockResolvedValue({
  resource: {
    indexingPolicy: {
      automatic: true,
      indexingMode: "consistent",
      includedPaths: [{ path: "/*" }],
      excludedPaths: [],
    },
  },
});

jest.mock("Common/CosmosClient", () => ({
  client: () => ({
    database: () => ({
      container: () => ({
        items: {
          query: (...args: unknown[]) => {
            mockQuery(...args);
            return { fetchAll: mockFetchAll, fetchNext: mockFetchNext };
          },
        },
        read: mockRead,
        replace: mockReplace,
      }),
    }),
  }),
}));

jest.mock("./StylesAdvisor", () => ({
  useIndexAdvisorStyles: () => ({}),
}));

jest.mock("../../../Utils/NotificationConsoleUtils", () => ({
  logConsoleProgress: (...args: unknown[]) => {
    mockLogConsoleProgress(...args);
    return () => {};
  },
}));

jest.mock("../../../Common/ErrorHandlingUtils", () => ({
  handleError: (...args: unknown[]) => mockHandleError(...args),
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockFetchAll.mockResolvedValue({ indexMetrics: indexMetricsResponse });
  mockFetchNext.mockResolvedValue({ indexMetrics: indexMetricsResponse });
  mockGetQueryExecutionSettings.mockReturnValue({
    ruThreshold: 5000,
    enableQueryControl: true,
    maxDegreeOfParallelism: 1,
  });
});

describe("ResultsView RU threshold notice", () => {
  const renderResultsView = (queryResults = mockQueryResults) =>
    render(
      <ResultsView
        queryResults={queryResults}
        isMongoDB={false}
        executeQueryDocumentsPage={jest.fn().mockResolvedValue(undefined)}
      />,
    );

  test("shows the accumulated charge, configured limit, and query-control hint when automatic fetching pauses", () => {
    renderResultsView({
      ...mockQueryResults,
      hasMoreResults: true,
      requestCharge: 6240,
      ruThresholdExceeded: true,
      ruThresholdContext: { limit: 5000, queryControlEnabled: false },
    });

    expect(screen.getByText(/Automatic fetching paused/)).toHaveTextContent("6,240 RU");
    expect(screen.getByText(/Automatic fetching paused/)).toHaveTextContent("5,000 RU");
    expect(screen.getByText(/Enable query control and lower Max degree of parallelism/)).toBeInTheDocument();
    expect(screen.getByText(/A single partition response can still exceed the RU limit/)).toBeInTheDocument();
    expect(screen.getByText("Load more")).toBeInTheDocument();
  });

  test("omits the query-control hint when query control was enabled", () => {
    renderResultsView({
      ...mockQueryResults,
      requestCharge: 6240,
      ruThresholdExceeded: true,
      ruThresholdContext: { limit: 5000, queryControlEnabled: true },
    });

    expect(screen.getByText(/Automatic fetching paused/)).toBeInTheDocument();
    expect(screen.queryByText(/Enable query control and lower Max degree of parallelism/)).not.toBeInTheDocument();
  });

  test("does not show the notice when the threshold was not exceeded", () => {
    renderResultsView(mockQueryResults);

    expect(screen.queryByText(/Automatic fetching paused/)).not.toBeInTheDocument();
  });
});

describe("IndexAdvisorTab Basic Tests", () => {
  test("component renders without crashing", () => {
    const { container } = render(
      <IndexAdvisorTab queryEditorContent="SELECT * FROM c" databaseId="db1" containerId="col1" />,
    );
    expect(container).toBeTruthy();
  });

  test("renders component and handles missing parameters", () => {
    const { container } = render(<IndexAdvisorTab />);
    expect(container).toBeTruthy();
    // Should not crash when parameters are missing
  });

  test("fetches index metrics with query results", async () => {
    render(
      <IndexAdvisorTab
        queryResults={mockQueryResults}
        queryEditorContent="SELECT * FROM c"
        databaseId="db1"
        containerId="col1"
      />,
    );
    await waitFor(() => expect(mockFetchNext).toHaveBeenCalled());
  });

  test("fetches index metrics from one response with the RU-limit execution settings", async () => {
    render(
      <IndexAdvisorTab
        queryResults={mockQueryResults}
        queryEditorContent="SELECT * FROM c WHERE c.sId = 1"
        databaseId="db1"
        containerId="col1"
      />,
    );
    await waitFor(() => expect(mockFetchNext).toHaveBeenCalledTimes(1));
    expect(mockQuery).toHaveBeenCalledWith(
      { query: "SELECT * FROM c WHERE c.sId = 1" },
      expect.objectContaining({ populateIndexMetrics: true, enableQueryControl: true, maxDegreeOfParallelism: 1 }),
    );
    expect(mockFetchAll).not.toHaveBeenCalled();
    expect(await screen.findByText("/foo/?")).toBeInTheDocument();
  });

  test("displays content after loading", async () => {
    render(
      <IndexAdvisorTab
        queryResults={mockQueryResults}
        queryEditorContent="SELECT * FROM c"
        databaseId="db1"
        containerId="col1"
      />,
    );
    // Wait for the component to finish loading
    await waitFor(() => expect(mockFetchNext).toHaveBeenCalled());
    // Component should have rendered some content
    expect(screen.getByText(/Index Advisor/i)).toBeInTheDocument();
  });

  test("calls log console progress when fetching metrics", async () => {
    render(
      <IndexAdvisorTab
        queryResults={mockQueryResults}
        queryEditorContent="SELECT * FROM c"
        databaseId="db1"
        containerId="col1"
      />,
    );
    await waitFor(() => expect(mockLogConsoleProgress).toHaveBeenCalled());
  });

  test("handles error when fetch fails", async () => {
    mockFetchNext.mockRejectedValueOnce(new Error("fetch failed"));
    render(
      <IndexAdvisorTab
        queryResults={mockQueryResults}
        queryEditorContent="SELECT * FROM c"
        databaseId="db1"
        containerId="col1"
      />,
    );
    await waitFor(() => expect(mockHandleError).toHaveBeenCalled(), { timeout: 3000 });
  });

  test("renders with all required props", () => {
    const { container } = render(
      <IndexAdvisorTab
        queryResults={mockQueryResults}
        queryEditorContent="SELECT * FROM c"
        databaseId="testDb"
        containerId="testContainer"
      />,
    );
    expect(container).toBeTruthy();
    expect(container.firstChild).toBeTruthy();
  });
});
