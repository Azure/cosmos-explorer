import { t } from "Localization/t";
import { FabricWorkspace } from "Utils/FabricWorkspaces";
import {
  buildCopyJobContent,
  createCopyJob,
  createCosmosConnection,
  FabricConnection,
  getCopyJobDefinition,
  getWarehouseEndpoint,
  getWorkspaceIdentity,
  isConnectionForAccount,
  listConnections,
  listItems,
  listJobInstances,
  OneLakeTable,
  parseCopyJobContent,
  provisionWorkspaceIdentity,
  runCopyJob,
} from "Utils/ReverseEtlApi";
import { getContainerAccess, grantContainerWriteAccess } from "Utils/ReverseEtlCosmosAccess";
import { ContainerTarget } from "./types";

export type CreateOperationId = "identity" | "access" | "connection" | "copyJob" | "run";
export type OperationState = "pending" | "running" | "done" | "alreadyDone" | "skipped" | "failed";

export interface OperationStatus {
  id: CreateOperationId;
  state: OperationState;
  error?: unknown;
}

export interface CreateCopyJobInput {
  target: ContainerTarget;
  accountName: string;
  workspace: FabricWorkspace;
  sourceItem: { id: string; type: "Lakehouse" | "Warehouse" };
  table: OneLakeTable;
  displayName: string;
  description: string;
  runAfterCreation: boolean;
  copyJobId?: string;
}

export class CopyJobNameInUseError extends Error {
  name = "CopyJobNameInUseError";
}

// Connections are visible only to the people they're shared with, so new ones include the creator to keep names unique.
export const connectionName = (accountName: string, workspaceName: string, userName?: string): string =>
  `Cosmos DB ${accountName} · ${workspaceName}${userName ? ` · ${userName}` : ""}`.slice(0, 200);

export const connectionUserName = (token: string): string | undefined => {
  const payload = token.split(".")[1];
  if (!payload) {
    return undefined;
  }
  try {
    const binary = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
    const claims: unknown = JSON.parse(
      new TextDecoder().decode(Uint8Array.from(binary, (character) => character.charCodeAt(0))),
    );
    if (typeof claims !== "object" || claims === null) {
      return undefined;
    }
    const record = claims as Record<string, unknown>;
    const name = [record.upn, record.preferred_username, record.unique_name, record.email].find(
      (value): value is string => typeof value === "string" && value.trim() !== "",
    );
    return name?.trim();
  } catch {
    return undefined;
  }
};

const operationIds: CreateOperationId[] = ["identity", "access", "connection", "copyJob", "run"];

export const findReusableConnection = (
  connections: FabricConnection[],
  target: ContainerTarget,
  accountName: string,
  workspaceName: string,
  userName?: string,
): FabricConnection | undefined => {
  const baseName = connectionName(accountName, workspaceName);
  const candidates = connections.filter(
    (c) =>
      isConnectionForAccount(c, target.documentEndpoint) &&
      c.credentialType === "WorkspaceIdentity" &&
      (c.displayName === baseName || c.displayName.startsWith(`${baseName} · `)),
  );
  const ownName = userName && connectionName(accountName, workspaceName, userName);
  return candidates.find((c) => c.displayName === ownName) ?? candidates[0];
};

export const runCreateCopyJob = async (
  token: () => Promise<string>,
  input: CreateCopyJobInput,
  onStatus: (status: OperationStatus) => void,
  onCopyJobId: (id: string) => void,
  signal: AbortSignal,
): Promise<{ copyJobId: string; runStarted: boolean }> => {
  const { workspace, sourceItem, table, displayName, target } = input;
  const { accountId, documentEndpoint, databaseId, containerId } = target;
  const checkAbort = () => {
    if (signal.aborted) {
      throw signal.reason;
    }
  };
  const report = (status: OperationStatus) => {
    checkAbort();
    onStatus(status);
    checkAbort();
  };
  for (const id of operationIds) {
    report({ id, state: "pending" });
  }

  let id: CreateOperationId = "identity";
  const begin = async (operation: CreateOperationId) => {
    id = operation;
    report({ id, state: "running" });
    const currentToken = await token();
    checkAbort();
    return currentToken;
  };

  try {
    const identityToken = await begin("identity");
    const existingIdentity = await getWorkspaceIdentity(identityToken, workspace.id, signal);
    checkAbort();
    const identity =
      existingIdentity ?? (await provisionWorkspaceIdentity(identityToken, workspace.id, signal)).identity;
    if (!identity) {
      throw new Error(t("reverseEtl.checks.workspaceIdentityPending", { workspace: workspace.displayName }));
    }
    report({ id, state: existingIdentity ? "alreadyDone" : "done" });

    await begin("access");
    const accessArgs = [accountId, identity.servicePrincipalId, databaseId, containerId, signal] as const;
    const { canWrite } = await getContainerAccess(...accessArgs);
    checkAbort();
    if (!canWrite) {
      await grantContainerWriteAccess(...accessArgs);
    }
    report({ id, state: canWrite ? "alreadyDone" : "done" });

    const connectionToken = await begin("connection");
    const userName = connectionUserName(connectionToken);
    const name = connectionName(input.accountName, workspace.displayName, userName);
    const existingConnection = findReusableConnection(
      await listConnections(connectionToken, signal),
      target,
      input.accountName,
      workspace.displayName,
      userName,
    );
    checkAbort();
    const connectionId =
      existingConnection?.id ??
      (await createCosmosConnection(connectionToken, name, documentEndpoint, "WorkspaceIdentity", signal));
    report({ id, state: existingConnection ? "alreadyDone" : "done" });

    const jobToken = await begin("copyJob");
    const content = buildCopyJobContent({
      workspaceId: workspace.id,
      source:
        sourceItem.type === "Warehouse"
          ? {
              type: "Warehouse",
              id: sourceItem.id,
              endpoint: await getWarehouseEndpoint(jobToken, workspace.id, sourceItem.id, signal),
            }
          : { type: "Lakehouse", id: sourceItem.id },
      table,
      cosmosConnectionId: connectionId,
      databaseId,
      containerId,
    });
    const jobs = (await listItems(jobToken, workspace.id, signal)).filter((item) => item.type === "CopyJob");
    const candidate =
      jobs.find((job) => job.id.toLowerCase() === input.copyJobId?.toLowerCase()) ??
      jobs.find((job) => job.displayName === displayName);
    checkAbort();
    let copyJobId: string;
    if (candidate) {
      const parts = await getCopyJobDefinition(jobToken, workspace.id, candidate.id, signal);
      const part = parts.find((p) => p.path === "copyjob-content.json");
      const summary = part && parseCopyJobContent(part.content);
      if (
        !summary ||
        summary.sourceItemId?.toLowerCase() !== sourceItem.id.toLowerCase() ||
        summary.destinationConnectionId?.toLowerCase() !== connectionId.toLowerCase() ||
        summary.databaseId !== databaseId ||
        !summary.activities.some(
          (a) => a.table === table.name && (a.schema ?? "") === (table.schema ?? "") && a.containerId === containerId,
        )
      ) {
        throw new CopyJobNameInUseError(displayName);
      }
      copyJobId = candidate.id;
    } else {
      const created = await createCopyJob(jobToken, workspace.id, displayName, signal, {
        content,
        description: input.description,
      });
      if (!created) {
        throw new Error(t("reverseEtl.checks.createCopyJobPending"));
      }
      copyJobId = created;
    }
    checkAbort();
    onCopyJobId(copyJobId);
    report({ id, state: candidate ? "alreadyDone" : "done" });

    const runToken = await begin("run");
    let state: OperationState = "skipped";
    if (input.runAfterCreation) {
      const runs = await listJobInstances(runToken, workspace.id, copyJobId, signal);
      checkAbort();
      if (runs.length) {
        state = "alreadyDone";
      } else {
        await runCopyJob(runToken, workspace.id, copyJobId, signal);
        state = "done";
      }
    }
    report({ id, state });
    return { copyJobId, runStarted: state === "done" };
  } catch (error) {
    report({ id, state: "failed", error });
    throw error;
  }
};
