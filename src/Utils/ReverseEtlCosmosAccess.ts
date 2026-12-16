import { configContext } from "ConfigContext";
import { t } from "Localization/t";
import { armRequest } from "Utils/arm/request";
import { v4 as uuidv4 } from "uuid";

const apiVersion = "2025-04-15";
const builtInDataContributor = "00000000-0000-0000-0000-000000000002";

// A copy job that upserts documents needs to read account metadata and upsert items.
const requiredDataActions = [
  "Microsoft.DocumentDB/databaseAccounts/readMetadata",
  "Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers/items/upsert",
];

interface SqlRoleAssignment {
  id?: string;
  properties?: { roleDefinitionId?: string; principalId?: string; scope?: string };
}

interface SqlRoleDefinition {
  properties?: {
    roleName?: string;
    permissions?: { dataActions?: string[]; notDataActions?: string[] }[];
  };
}

export interface ContainerAccess {
  canWrite: boolean;
  // Role assignments of the principal that cover the container, for example "Cosmos DB Built-in Data Contributor".
  roles: string[];
}

const normalize = (value: string): string => value.trim().replace(/\/+$/, "").toLowerCase();

const actionMatches = (pattern: string, action: string): boolean =>
  new RegExp(
    `^${pattern
      .split("*")
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*")}$`,
    "i",
  ).test(action);

const allowsWrite = (definition: SqlRoleDefinition): boolean => {
  const permissions = definition.properties?.permissions ?? [];
  return requiredDataActions.every((action) =>
    permissions.some(
      (permission) =>
        (permission.dataActions ?? []).some((pattern) => actionMatches(pattern, action)) &&
        !(permission.notDataActions ?? []).some((pattern) => actionMatches(pattern, action)),
    ),
  );
};

// An assignment covers the container when its scope is the account, the database, or the container itself.
const coversContainer = (scope: string, accountId: string, databaseId: string, containerId: string): boolean => {
  const database = `${accountId}/dbs/${databaseId}`;
  return [accountId, database, `${database}/colls/${containerId}`].map(normalize).includes(normalize(scope));
};

const accountPath = (accountId: string): string => {
  // Only a Cosmos DB account resource ID may be used to build ARM paths.
  if (
    !/^\/subscriptions\/[^/]+\/resourceGroups\/[^/]+\/providers\/Microsoft\.DocumentDB\/databaseAccounts\/[^/]+$/i.test(
      accountId,
    )
  ) {
    throw new Error(t("reverseEtl.checks.noAccountId"));
  }
  return accountId;
};

const listAssignments = async (account: string, signal: AbortSignal): Promise<SqlRoleAssignment[]> =>
  (
    await armRequest<{ value?: SqlRoleAssignment[] }>({
      host: configContext.ARM_ENDPOINT,
      path: `${account}/sqlRoleAssignments`,
      method: "GET",
      apiVersion,
      signal,
    })
  ).value ?? [];

const isPrincipal = (assignment: SqlRoleAssignment, principalId: string): boolean =>
  assignment.properties?.principalId?.toLowerCase() === principalId.toLowerCase();

export const getRoleAssignmentPermissions = async (
  accountId: string,
  signal: AbortSignal,
): Promise<{ canCreate: boolean; canDelete: boolean }> => {
  const { value } = await armRequest<{ value: { actions?: string[]; notActions?: string[] }[] }>({
    host: configContext.ARM_ENDPOINT,
    path: `${accountPath(accountId)}/providers/Microsoft.Authorization/permissions`,
    method: "GET",
    apiVersion: "2022-04-01",
    signal,
  });
  const allowed = (action: string): boolean =>
    value.some(
      ({ actions, notActions }) =>
        actions?.some((pattern) => actionMatches(pattern, action)) &&
        !notActions?.some((pattern) => actionMatches(pattern, action)),
    );
  return {
    canCreate: allowed("Microsoft.DocumentDB/databaseAccounts/sqlRoleAssignments/write"),
    canDelete: allowed("Microsoft.DocumentDB/databaseAccounts/sqlRoleAssignments/delete"),
  };
};

const getRoleDefinition = (path: string, signal: AbortSignal): Promise<SqlRoleDefinition> =>
  armRequest<SqlRoleDefinition>({ host: configContext.ARM_ENDPOINT, path, method: "GET", apiVersion, signal });

export const getContainerAccess = async (
  accountId: string,
  principalId: string,
  databaseId: string,
  containerId: string,
  signal: AbortSignal,
): Promise<ContainerAccess> => {
  const account = accountPath(accountId);
  const value = await listAssignments(account, signal);
  const definitionPrefix = `${normalize(account)}/sqlroledefinitions/`;
  const assignments = value.filter(
    (assignment) =>
      isPrincipal(assignment, principalId) &&
      // The ID becomes a request path, so it must stay under this account (never an absolute URL).
      !!assignment.properties?.roleDefinitionId &&
      normalize(assignment.properties.roleDefinitionId).startsWith(definitionPrefix) &&
      coversContainer(assignment.properties.scope ?? "", account, databaseId, containerId),
  );
  const definitionIds = Array.from(
    new Set(assignments.map((assignment) => assignment.properties?.roleDefinitionId as string)),
  );
  const definitions = await Promise.all(definitionIds.map((id) => getRoleDefinition(id, signal)));
  return {
    canWrite: definitions.some(allowsWrite),
    roles: definitions.map((definition, index) => definition.properties?.roleName ?? definitionIds[index]),
  };
};

export const listContainerWriters = async (
  accountId: string,
  databaseId: string,
  containerId: string,
  signal: AbortSignal,
): Promise<Set<string>> => {
  const account = accountPath(accountId);
  const definitionPrefix = `${normalize(account)}/sqlroledefinitions/`;
  const writeByDefinition = new Map<string, boolean>();
  const writers = new Set<string>();
  for (const { properties } of await listAssignments(account, signal)) {
    const { principalId, roleDefinitionId, scope } = properties ?? {};
    if (!principalId || !roleDefinitionId || !scope || !coversContainer(scope, account, databaseId, containerId)) {
      continue;
    }
    const key = normalize(roleDefinitionId);
    if (!key.startsWith(definitionPrefix)) {
      continue;
    }
    if (!writeByDefinition.has(key)) {
      writeByDefinition.set(key, allowsWrite(await getRoleDefinition(roleDefinitionId, signal)));
    }
    if (writeByDefinition.get(key)) {
      writers.add(principalId.toLowerCase());
    }
  }
  return writers;
};

const listDeletableAssignments = async (
  account: string,
  principalId: string,
  signal: AbortSignal,
): Promise<SqlRoleAssignment[]> => {
  const assignmentPrefix = `${normalize(account)}/sqlroleassignments/`;
  return (await listAssignments(account, signal)).filter(
    (assignment) =>
      isPrincipal(assignment, principalId) &&
      // The ID becomes a request path, so it must stay under this account (never an absolute URL).
      !!assignment.id &&
      normalize(assignment.id).startsWith(assignmentPrefix),
  );
};

const deleteAssignments = async (assignments: SqlRoleAssignment[], signal: AbortSignal): Promise<void> => {
  for (const assignment of assignments) {
    try {
      await armRequest({
        host: configContext.ARM_ENDPOINT,
        path: assignment.id as string,
        method: "DELETE",
        apiVersion,
        signal,
      });
    } catch (error) {
      // armRequest parses every response as JSON; an accepted DELETE may have an empty body.
      if (!(error instanceof SyntaxError)) {
        throw error;
      }
    }
  }
};

export const removeContainerAccess = async (
  accountId: string,
  principalId: string,
  databaseId: string,
  containerId: string,
  signal: AbortSignal,
): Promise<number> => {
  const account = accountPath(accountId);
  const role = normalize(`${account}/sqlRoleDefinitions/${builtInDataContributor}`);
  const containerScope = `/dbs/${databaseId}/colls/${containerId}`;
  const assignments = (await listDeletableAssignments(account, principalId, signal)).filter(({ properties }) => {
    const scope = (properties?.scope ?? "").trim().replace(/\/+$/, "");
    return (
      normalize(properties?.roleDefinitionId ?? "") === role &&
      scope.slice(0, account.length).toLowerCase() === account.toLowerCase() &&
      scope.slice(account.length) === containerScope
    );
  });
  await deleteAssignments(assignments, signal);
  return assignments.length;
};

// Deletes every Cosmos DB role assignment the principal has on this account, at any scope, and returns their scopes.
// Run it before deleting a workspace identity so no orphaned assignments are left behind.
export const removeAllAccess = async (
  accountId: string,
  principalId: string,
  signal: AbortSignal,
  verifyMs = 3000,
  verifyAttempts = 10,
): Promise<string[]> => {
  const account = accountPath(accountId);
  const assignments = await listDeletableAssignments(account, principalId, signal);
  await deleteAssignments(assignments, signal);
  // Deletion can finish asynchronously, so confirm it before reporting success.
  for (let attempt = 0; attempt < verifyAttempts; attempt++) {
    const remaining = (await listAssignments(account, signal)).filter((assignment) =>
      isPrincipal(assignment, principalId),
    );
    if (remaining.length === 0) {
      return assignments.map((assignment) => assignment.properties?.scope ?? "");
    }
    await wait(verifyMs, signal);
  }
  throw new Error(t("reverseEtl.checks.accessStillBeingRemoved"));
};

// Cosmos DB validates the principal in Entra ID, which can lag a few minutes behind a newly created identity.
const isPrincipalNotFound = (error: unknown): boolean =>
  error instanceof Error && /principal ID .* was not found in the AAD tenant/i.test(error.message);

const wait = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true },
    );
  });

// Grants Cosmos DB Built-in Data Contributor on just this container.
export const grantContainerWriteAccess = async (
  accountId: string,
  principalId: string,
  databaseId: string,
  containerId: string,
  signal: AbortSignal,
  retryMs = 10_000,
  attempts = 6,
): Promise<void> => {
  const account = accountPath(accountId);
  // One ID for every attempt, so a retry updates the same assignment instead of adding a duplicate.
  const assignmentPath = `${account}/sqlRoleAssignments/${uuidv4()}`;
  for (let attempt = 1; ; attempt++) {
    try {
      // armRequest polls the operation a 202 returns, so this resolves only once the assignment exists.
      await armRequest({
        host: configContext.ARM_ENDPOINT,
        path: assignmentPath,
        method: "PUT",
        apiVersion,
        body: {
          properties: {
            roleDefinitionId: `${account}/sqlRoleDefinitions/${builtInDataContributor}`,
            principalId,
            scope: `${account}/dbs/${databaseId}/colls/${containerId}`,
          },
        },
        signal,
      });
      return;
    } catch (error) {
      if (!isPrincipalNotFound(error)) {
        throw error;
      }
      if (attempt >= attempts) {
        throw new Error(t("reverseEtl.checks.identityNotReplicated"));
      }
      await wait(retryMs, signal);
    }
  }
};
