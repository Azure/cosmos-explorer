import { CosmosClient } from "@azure/cosmos";
import * as CosmosClientProvider from "Common/CosmosClient";
import { nextPage } from "Common/IteratorUtilities";
import { Platform, updateConfigContext } from "ConfigContext";
import * as TelemetryProcessor from "Shared/Telemetry/TelemetryProcessor";
import { updateUserContext } from "UserContext";
import { getQueryExecutionSettings, queryPagesUntilContentPresent } from "Utils/QueryUtils";
import { LocalStorageUtility, StorageKey } from "../../Shared/StorageUtility";
import { getCommonQueryOptions, queryDocuments } from "./queryDocuments";

describe("getCommonQueryOptions", () => {
  beforeEach(() => localStorage.clear());

  it("builds the correct default options objects", () => {
    expect(getCommonQueryOptions({})).toMatchSnapshot();
  });
  it("reads from localStorage", () => {
    LocalStorageUtility.setEntryNumber(StorageKey.ActualItemPerPage, 37);
    LocalStorageUtility.setEntryNumber(StorageKey.MaxDegreeOfParellism, 17);
    expect(getCommonQueryOptions({})).toMatchSnapshot();
  });

  it("keeps explicit query-control options instead of replacing them with saved preferences", () => {
    LocalStorageUtility.setEntryBoolean(StorageKey.QueryControlEnabled, false);
    LocalStorageUtility.setEntryNumber(StorageKey.MaxDegreeOfParellism, 6);

    expect(getCommonQueryOptions({ enableQueryControl: true, maxDegreeOfParallelism: 1 })).toMatchObject({
      enableQueryControl: true,
      maxDegreeOfParallelism: 1,
    });
  });

  it("preserves explicit false and zero options", () => {
    LocalStorageUtility.setEntryBoolean(StorageKey.QueryControlEnabled, true);
    LocalStorageUtility.setEntryNumber(StorageKey.MaxDegreeOfParellism, 6);

    expect(getCommonQueryOptions({ enableQueryControl: false, maxDegreeOfParallelism: 0 })).toMatchObject({
      enableQueryControl: false,
      maxDegreeOfParallelism: 0,
    });
  });
});

describe("RU-limited queries through the Cosmos SDK", () => {
  let sdkClient: CosmosClient;
  let queryRanges: string[];
  let responseCharge: number;

  beforeEach(() => {
    localStorage.clear();
    updateConfigContext({ platform: Platform.Portal });
    updateUserContext({ apiType: "SQL" });
    LocalStorageUtility.setEntryBoolean(StorageKey.RUThresholdEnabled, true);
    LocalStorageUtility.setEntryNumber(StorageKey.RUThreshold, 5);
    LocalStorageUtility.setEntryBoolean(StorageKey.QueryControlEnabled, false);
    LocalStorageUtility.setEntryNumber(StorageKey.MaxDegreeOfParellism, 6);
    jest.spyOn(TelemetryProcessor, "trace").mockImplementation();
    queryRanges = [];
    responseCharge = 5;

    sdkClient = new CosmosClient({
      endpoint: "https://query-test.invalid",
      tokenProvider: async () => "synthetic-token",
      connectionPolicy: { enableEndpointDiscovery: false, enableBackgroundEndpointRefreshing: false },
      httpClient: {
        sendRequest: async (request) => {
          const path = new URL(request.url).pathname;
          let body: object;
          let charge = 0;
          if (path === "/") {
            body = {
              readableLocations: [],
              writableLocations: [],
              consistencyPolicy: { defaultConsistencyLevel: "Session" },
            };
          } else if (path.endsWith("/pkranges")) {
            body = {
              PartitionKeyRanges: [
                { id: "0", minInclusive: "", maxExclusive: "40" },
                { id: "1", minInclusive: "40", maxExclusive: "80" },
                { id: "2", minInclusive: "80", maxExclusive: "C0" },
                { id: "3", minInclusive: "C0", maxExclusive: "FF" },
              ],
            };
          } else if (request.headers.get("x-ms-cosmos-is-query-plan-request") === "True") {
            body = {
              partitionedQueryExecutionInfoVersion: 2,
              queryInfo: {
                distinctType: "None",
                hasSelectValue: false,
                orderBy: [],
                orderByExpressions: [],
                groupByExpressions: [],
                groupByAliasToAggregateType: {},
                aggregates: [],
              },
              queryRanges: [{ min: "", max: "FF", isMinInclusive: true, isMaxInclusive: false }],
            };
          } else if (request.method === "POST" && path.endsWith("/docs")) {
            const range = request.headers.get("x-ms-documentdb-partitionkeyrangeid");
            queryRanges.push(range);
            charge = responseCharge;
            body = {
              Documents: range === "0" ? [] : Array.from({ length: 20 }, (_, id) => ({ id: `${range}-${id}` })),
            };
          } else if (request.method === "GET" && path.endsWith("/colls/container")) {
            body = {
              id: "container",
              _rid: "AAAAAAEAAAA=",
              partitionKey: { paths: ["/id"], kind: "Hash", version: 2 },
            };
          } else {
            throw new Error(`Unexpected mock SDK request: ${request.method} ${path}`);
          }
          request.headers.set("x-ms-request-charge", String(charge));
          return { request, status: 200, headers: request.headers, bodyAsText: JSON.stringify(body) };
        },
      },
    });
    jest.spyOn(CosmosClientProvider, "client").mockReturnValue(sdkClient);
  });

  afterEach(() => {
    sdkClient.dispose();
    jest.restoreAllMocks();
  });

  it.each([5, 12])("pauses after one empty %s RU partition response until an explicit next fetch", async (charge) => {
    responseCharge = charge;
    const settings = getQueryExecutionSettings();
    const iterator = queryDocuments("database", "container", "SELECT * FROM c", {
      enableQueryControl: settings.enableQueryControl,
      maxDegreeOfParallelism: settings.maxDegreeOfParallelism,
      bufferItems: false,
    });
    const fetch = (index: number) => nextPage(iterator, index);

    const first = await queryPagesUntilContentPresent(0, fetch, settings);

    expect(queryRanges).toEqual(["0"]);
    expect(first.requestCharge).toBe(charge);
    expect(first.itemCount).toBe(0);
    expect(first.hasMoreResults).toBe(true);
    expect(first.ruThresholdExceeded).toBe(true);

    const next = await queryPagesUntilContentPresent(first.lastItemIndex, fetch, settings);

    expect(queryRanges).toHaveLength(2);
    expect(next.requestCharge).toBe(charge);
    expect(next.itemCount).toBe(20);
    expect(next.ruThresholdExceeded).toBe(true);
  });

  it("keeps normal SDK page assembly and fan-out when the RU limit is disabled", async () => {
    LocalStorageUtility.setEntryBoolean(StorageKey.RUThresholdEnabled, false);
    const settings = getQueryExecutionSettings();
    const iterator = queryDocuments("database", "container", "SELECT * FROM c", {
      enableQueryControl: settings.enableQueryControl,
      maxDegreeOfParallelism: settings.maxDegreeOfParallelism,
    });

    const result = await queryPagesUntilContentPresent(0, (index) => nextPage(iterator, index), settings);

    expect(queryRanges).toHaveLength(4);
    expect(result.itemCount).toBe(60);
    expect(result.requestCharge).toBe(20);
    expect(result.ruThresholdExceeded).toBeUndefined();
  });
});
