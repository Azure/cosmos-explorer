jest.mock("Utils/arm/request");
jest.mock("Common/ErrorHandlingUtils", () => ({ handleError: jest.fn() }));
import { createGlobalSecondaryIndex } from "Common/dataAccess/createMaterializedView";
import { DatabaseAccount } from "Contracts/DataModels";
import { updateUserContext } from "UserContext";
import { SqlContainerCreateUpdateParameters } from "Utils/arm/generatedClients/cosmos/types";
import { armRequest } from "Utils/arm/request";

describe("createGlobalSecondaryIndex", () => {
  beforeEach(() => {
    jest.mocked(armRequest).mockReset();
    jest.mocked(armRequest).mockResolvedValue({ properties: { resource: { id: "mview2" } } });
    updateUserContext({
      subscriptionId: "sub",
      resourceGroup: "rg",
      databaseAccount: { name: "account" } as DatabaseAccount,
    });
  });

  it("adds the GSI resourceId to the materialized view definition", async () => {
    await createGlobalSecondaryIndex({
      databaseId: "test",
      materializedViewId: "mview2",
      materializedViewDefinition: { sourceCollectionId: "source", definition: "select * from c" },
      databaseLevelThroughput: false,
      offerThroughput: 2000,
    });

    const { body } = jest.mocked(armRequest).mock.lastCall[0] as { body: SqlContainerCreateUpdateParameters };
    expect(body.properties.resource.materializedViewDefinition).toEqual({
      sourceCollectionId: "source",
      definition: "select * from c",
      resourceId:
        "/subscriptions/sub/resourceGroups/rg/providers/Microsoft.DocumentDb/databaseAccounts/account" +
        "/sqlDatabases/test/containers/source/globalSecondaryIndexes/mview2",
    });
  });
});
