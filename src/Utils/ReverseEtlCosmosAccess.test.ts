import { armRequest } from "Utils/arm/request";
import { getContainerAccess, grantContainerWriteAccess, removeAllAccess } from "./ReverseEtlCosmosAccess";

jest.mock("Utils/arm/request", () => ({ armRequest: jest.fn() }));

const account = "/subscriptions/sub/resourceGroups/rg/providers/Microsoft.DocumentDB/databaseAccounts/acct";
const principal = "a8cc5349-5358-4f3b-9d41-1f8b59d707ae";
const signal = new AbortController().signal;
const contributor = `${account}/sqlRoleDefinitions/00000000-0000-0000-0000-000000000002`;
const reader = `${account}/sqlRoleDefinitions/00000000-0000-0000-0000-000000000001`;

const definitions: Record<string, unknown> = {
  [contributor]: {
    properties: {
      roleName: "Cosmos DB Built-in Data Contributor",
      permissions: [
        {
          dataActions: [
            "Microsoft.DocumentDB/databaseAccounts/readMetadata",
            "Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers/*",
            "Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers/items/*",
          ],
        },
      ],
    },
  },
  [reader]: {
    properties: {
      roleName: "Cosmos DB Built-in Data Reader",
      permissions: [
        {
          dataActions: [
            "Microsoft.DocumentDB/databaseAccounts/readMetadata",
            "Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers/items/read",
          ],
        },
      ],
    },
  },
};

const assignment = (roleDefinitionId: string, scope: string, principalId = principal) => ({
  properties: { roleDefinitionId, scope, principalId },
});

const mockAssignments = (value: unknown[]) =>
  jest.mocked(armRequest).mockImplementation(async ({ path, method }) => {
    if (method === "GET" && path === `${account}/sqlRoleAssignments`) {
      return { value };
    }
    if (method === "GET" && definitions[path]) {
      return definitions[path];
    }
    throw new Error(`Unexpected ARM call ${method} ${path}`);
  });

beforeEach(() => jest.mocked(armRequest).mockReset());

describe("getContainerAccess", () => {
  it.each([
    ["the account", `${account}/`],
    ["the database", `${account}/dbs/ef12`],
    ["the container", `${account}/dbs/ef12/colls/orders`],
  ])("allows writes when a contributor role covers %s", async (_, scope) => {
    mockAssignments([assignment(contributor, scope)]);
    await expect(getContainerAccess(account, principal.toUpperCase(), "ef12", "orders", signal)).resolves.toEqual({
      canWrite: true,
      roles: ["Cosmos DB Built-in Data Contributor"],
    });
  });

  it("ignores read-only roles, other containers and other principals", async () => {
    mockAssignments([
      assignment(reader, `${account}/dbs/ef12`),
      assignment(contributor, `${account}/dbs/ef12/colls/other`),
      assignment(contributor, `${account}/dbs/other`),
      assignment(contributor, account, "11111111-1111-1111-1111-111111111111"),
    ]);
    await expect(getContainerAccess(account, principal, "ef12", "orders", signal)).resolves.toEqual({
      canWrite: false,
      roles: ["Cosmos DB Built-in Data Reader"],
    });
  });

  it("respects notDataActions in custom roles", async () => {
    const custom = `${account}/sqlRoleDefinitions/custom`;
    definitions[custom] = {
      properties: {
        roleName: "No upserts",
        permissions: [
          {
            dataActions: ["Microsoft.DocumentDB/databaseAccounts/*"],
            notDataActions: ["Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers/items/upsert"],
          },
        ],
      },
    };
    mockAssignments([assignment(custom, account)]);
    await expect(getContainerAccess(account, principal, "ef12", "orders", signal)).resolves.toEqual({
      canWrite: false,
      roles: ["No upserts"],
    });
  });

  it("never requests a role definition outside the account", async () => {
    mockAssignments([assignment("https://attacker.example/sqlRoleDefinitions/x", account)]);
    await expect(getContainerAccess(account, principal, "ef12", "orders", signal)).resolves.toEqual({
      canWrite: false,
      roles: [],
    });
    expect(armRequest).toHaveBeenCalledTimes(1);
  });

  it("rejects anything but a Cosmos DB account resource ID", async () => {
    await expect(getContainerAccess("https://attacker.example", principal, "ef12", "orders", signal)).rejects.toThrow(
      "account resource ID",
    );
    expect(armRequest).not.toHaveBeenCalled();
  });
});

it("grants the built-in Data Contributor role on just the container", async () => {
  jest.mocked(armRequest).mockResolvedValue({});
  await grantContainerWriteAccess(account, principal, "ef12", "orders", signal);
  expect(armRequest).toHaveBeenCalledWith(
    expect.objectContaining({
      method: "PUT",
      path: expect.stringMatching(new RegExp(`^${account}/sqlRoleAssignments/[0-9a-f-]{36}$`)),
      body: {
        properties: {
          roleDefinitionId: contributor,
          principalId: principal,
          scope: `${account}/dbs/ef12/colls/orders`,
        },
      },
    }),
  );
  expect(jest.mocked(armRequest).mock.calls[0][0].signal).toBe(signal);
});

describe("granting to a just-created identity", () => {
  const notFound = () =>
    new Error(
      `The provided principal ID [${principal}] was not found in the AAD tenant(s) [72f988bf-86f1-41af-91ab-2d7cd011db47] which are associated with the customer's subscription.`,
    );

  it("retries until Entra ID has replicated the principal, always with the same assignment ID", async () => {
    jest.mocked(armRequest).mockRejectedValueOnce(notFound()).mockRejectedValueOnce(notFound()).mockResolvedValue({});
    await grantContainerWriteAccess(account, principal, "ef12", "orders", signal, 0);
    const paths = jest.mocked(armRequest).mock.calls.map(([options]) => options.path);
    expect(paths).toHaveLength(3);
    expect(new Set(paths).size).toBe(1);
  });

  it("explains the delay when the principal still isn't visible", async () => {
    jest.mocked(armRequest).mockRejectedValue(notFound());
    await expect(grantContainerWriteAccess(account, principal, "ef12", "orders", signal, 0, 3)).rejects.toThrow(
      "Azure can't see the new workspace identity yet",
    );
    expect(armRequest).toHaveBeenCalledTimes(3);
  });

  it("doesn't retry other failures", async () => {
    jest.mocked(armRequest).mockRejectedValue(new Error("AuthorizationFailed"));
    await expect(grantContainerWriteAccess(account, principal, "ef12", "orders", signal, 0)).rejects.toThrow(
      "AuthorizationFailed",
    );
    expect(armRequest).toHaveBeenCalledTimes(1);
  });
});

describe("removeAllAccess", () => {
  const mine = (name: string, scope: string) => ({
    id: `${account}/sqlRoleAssignments/${name}`,
    properties: { roleDefinitionId: contributor, scope, principalId: principal },
  });
  const listCall = (value: unknown[]) => ({ value });

  it("deletes every assignment of the principal on the account and confirms they're gone", async () => {
    const lists = [
      listCall([
        mine("a", `${account}/dbs/ef12/colls/orders`),
        mine("b", account),
        { ...mine("c", account), properties: { ...mine("c", account).properties, principalId: "someone-else" } },
        { ...mine("d", account), id: "https://attacker.example/sqlRoleAssignments/d" },
      ]),
      listCall([mine("b", account)]),
      listCall([]),
    ];
    jest.mocked(armRequest).mockImplementation(async ({ method, path }) => {
      if (method === "GET") {
        return lists.shift();
      }
      if (path.endsWith("/b")) {
        // An accepted DELETE with an empty body makes armRequest's JSON parsing throw.
        throw new SyntaxError("Unexpected end of JSON input");
      }
      return {};
    });
    await expect(removeAllAccess(account, principal, signal, 0)).resolves.toEqual([
      `${account}/dbs/ef12/colls/orders`,
      account,
    ]);
    const deletes = jest
      .mocked(armRequest)
      .mock.calls.filter(([options]) => options.method === "DELETE")
      .map(([options]) => options.path);
    expect(deletes).toEqual([`${account}/sqlRoleAssignments/a`, `${account}/sqlRoleAssignments/b`]);
  });

  it("reports assignments that are still listed after the deletes", async () => {
    jest
      .mocked(armRequest)
      .mockImplementation(async ({ method }) => (method === "GET" ? listCall([mine("a", account)]) : {}));
    await expect(removeAllAccess(account, principal, signal, 0, 2)).rejects.toThrow("still listed");
  });

  it("surfaces a failed delete", async () => {
    jest.mocked(armRequest).mockImplementation(async ({ method }) => {
      if (method === "GET") {
        return listCall([mine("a", account)]);
      }
      throw new Error("AuthorizationFailed");
    });
    await expect(removeAllAccess(account, principal, signal, 0)).rejects.toThrow("AuthorizationFailed");
  });
});
