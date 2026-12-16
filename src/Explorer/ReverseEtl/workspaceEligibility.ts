import { FabricAuthenticationRequiredError, FabricWorkspace, listFabricWorkspaces } from "Utils/FabricWorkspaces";
import { getWorkspaceIdentity, WorkspaceIdentity } from "Utils/ReverseEtlApi";
import { getRoleAssignmentPermissions, listContainerWriters } from "Utils/ReverseEtlCosmosAccess";
import { ContainerTarget } from "./types";

export type IneligibleReason = "personal" | "viewer" | "noIdentityNotAdmin" | "cannotGrantAccess";
export type WorkspaceAccess = "admin" | "contributor" | "viewer";

export interface WorkspaceEligibility {
  workspace: FabricWorkspace;
  access: WorkspaceAccess;
  identity?: WorkspaceIdentity;
  identityCanWrite: boolean;
  reason?: IneligibleReason;
  error?: unknown;
}

export const evaluateWorkspace = (input: {
  workspace: FabricWorkspace;
  access: WorkspaceAccess;
  identity?: WorkspaceIdentity;
  identityCanWrite: boolean;
  canCreateRoleAssignments: boolean;
}): IneligibleReason | undefined => {
  if (input.workspace.type === "Personal") {
    return "personal";
  }
  if (input.access === "viewer") {
    return "viewer";
  }
  if (!input.identity && input.access !== "admin") {
    return "noIdentityNotAdmin";
  }
  if ((!input.identity || !input.identityCanWrite) && !input.canCreateRoleAssignments) {
    return "cannotGrantAccess";
  }
  return undefined;
};

export const loadEligibility = async (
  token: string,
  target: ContainerTarget,
  onResult: (result: WorkspaceEligibility) => void,
  signal: AbortSignal,
  concurrency = 4,
  onWorkspaces?: (workspaces: FabricWorkspace[]) => void,
): Promise<void> => {
  const [workspaces, admins, contributors, writers, permissions] = await Promise.all([
    listFabricWorkspaces(token, signal),
    listFabricWorkspaces(token, signal, ["Admin"]),
    listFabricWorkspaces(token, signal, ["Admin", "Member", "Contributor"]),
    listContainerWriters(target.accountId, target.databaseId, target.containerId, signal),
    getRoleAssignmentPermissions(target.accountId, signal),
  ]);
  const adminIds = new Set(admins.map(({ id }) => id));
  const contributorIds = new Set(contributors.map(({ id }) => id));
  const throwIfAborted = (): void => {
    if (signal.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
  };
  const emit = (result: WorkspaceEligibility): void => {
    throwIfAborted();
    result.reason = evaluateWorkspace({ ...result, canCreateRoleAssignments: permissions.canCreate });
    onResult(result);
  };

  const pending: WorkspaceEligibility[] = [];
  throwIfAborted();
  onWorkspaces?.(workspaces);
  for (const workspace of workspaces) {
    const access = adminIds.has(workspace.id) ? "admin" : contributorIds.has(workspace.id) ? "contributor" : "viewer";
    const result: WorkspaceEligibility = { workspace, access, identityCanWrite: false };
    if (workspace.type === "Personal" || access === "viewer") {
      emit(result);
    } else {
      pending.push(result);
    }
  }

  let next = 0;
  let stopped = false;
  const worker = async (): Promise<void> => {
    while (!stopped && next < pending.length) {
      throwIfAborted();
      const result = pending[next++];
      try {
        result.identity = await getWorkspaceIdentity(token, result.workspace.id, signal);
      } catch (error) {
        throwIfAborted();
        if (
          error instanceof FabricAuthenticationRequiredError ||
          (error instanceof Error && error.name === "AbortError")
        ) {
          stopped = true;
          throw error;
        }
        if (!stopped) {
          onResult({ ...result, error });
        }
        continue;
      }
      if (!stopped) {
        result.identityCanWrite = !!result.identity && writers.has(result.identity.servicePrincipalId.toLowerCase());
        emit(result);
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, pending.length) }, worker));
  throwIfAborted();
};
