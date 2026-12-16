import { ContainerTarget } from "Explorer/ReverseEtl/types";
import {
  FabricAuthenticationRequiredError,
  FabricWorkspace,
  isRecord,
  listFabricWorkspaces,
} from "Utils/FabricWorkspaces";
import {
  CopyJobActivitySummary,
  CopyJobContentSummary,
  FabricConnection,
  FabricItem,
  getCopyJobDefinition,
  isConnectionForAccount,
  listConnections,
  listItems,
  parseCopyJobContent,
} from "Utils/ReverseEtlApi";

export interface CopyJobRow {
  workspace: FabricWorkspace;
  job: FabricItem;
  sourceItem?: FabricItem;
  summary: CopyJobContentSummary;
  activity: CopyJobActivitySummary;
  connection?: FabricConnection;
}

export type CopyJobScanEvent =
  | { kind: "match"; row: CopyJobRow }
  | { kind: "unconfirmed"; row: CopyJobRow }
  | { kind: "unreadable"; workspace: FabricWorkspace; job: FabricItem }
  | { kind: "workspaceFailed"; workspace: FabricWorkspace; error: unknown }
  | { kind: "progress"; scanned: number; total: number };

export const readWorkspaceCopyJobs = async (
  token: string,
  workspaceId: string,
  signal: AbortSignal,
): Promise<{ job: FabricItem; summary?: CopyJobContentSummary }[]> => {
  const jobs: { job: FabricItem; summary?: CopyJobContentSummary }[] = [];
  const items = await listItems(token, workspaceId, signal);
  for (const job of items) {
    if (job.type !== "CopyJob") {
      continue;
    }
    if (signal.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    let summary: CopyJobContentSummary | undefined;
    try {
      const parts = await getCopyJobDefinition(token, workspaceId, job.id, signal);
      const part = parts.find(({ path }) => path === "copyjob-content.json");
      summary = part && parseCopyJobContent(part.content);
    } catch (error) {
      if (error instanceof FabricAuthenticationRequiredError || (isRecord(error) && error.name === "AbortError")) {
        throw error;
      }
    }
    jobs.push({ job, summary });
  }
  if (signal.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
  return jobs;
};

export const scanCopyJobs = async (
  token: string,
  target: ContainerTarget,
  onEvent: (event: CopyJobScanEvent) => void,
  signal: AbortSignal,
  concurrency = 4,
  workspaceId?: string,
): Promise<void> => {
  const controller = new AbortController();
  const abort = () => controller.abort();
  let fatalError: unknown;
  const checkActive = (error?: unknown): void => {
    if (signal.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    if (
      !fatalError &&
      (error instanceof FabricAuthenticationRequiredError || (isRecord(error) && error.name === "AbortError"))
    ) {
      // Stop in-flight workspace requests, preserving the original error for every worker.
      fatalError = error;
      abort();
    }
    if (fatalError) {
      throw fatalError;
    }
  };

  checkActive();
  const [allWorkspaces, connections] = await Promise.all([
    listFabricWorkspaces(token, signal),
    listConnections(token, signal),
  ]);
  const workspaces =
    workspaceId === undefined
      ? allWorkspaces
      : allWorkspaces.filter(({ id }) => id.toLowerCase() === workspaceId.toLowerCase());
  const byId = new Map(connections.map((connection) => [connection.id.toLowerCase(), connection]));
  const total = workspaces.length;
  let next = 0;
  let scanned = 0;

  const worker = async (): Promise<void> => {
    while (next < total) {
      checkActive();
      const workspace = workspaces[next++];
      const items = await listItems(token, workspace.id, controller.signal).catch((error: unknown) => {
        checkActive(error);
        onEvent({ kind: "workspaceFailed", workspace, error });
        return [];
      });
      for (const job of items) {
        if (job.type !== "CopyJob") {
          continue;
        }
        checkActive();
        const parts = await getCopyJobDefinition(token, workspace.id, job.id, controller.signal).catch(
          (error: unknown) => {
            checkActive(error);
            return [];
          },
        );
        checkActive();
        const part = parts.find(({ path }) => path === "copyjob-content.json");
        const summary = part && parseCopyJobContent(part.content);
        if (!summary) {
          onEvent({ kind: "unreadable", workspace, job });
          continue;
        }
        if (
          summary.destinationType?.toLowerCase() !== "cosmosdb" ||
          summary.databaseId !== target.databaseId ||
          !summary.destinationConnectionId
        ) {
          continue;
        }
        const activity = summary.activities.find(({ containerId }) => containerId === target.containerId);
        if (!activity) {
          continue;
        }
        const connection = byId.get(summary.destinationConnectionId.toLowerCase());
        if (!connection || isConnectionForAccount(connection, target.documentEndpoint)) {
          const sourceItem =
            summary.sourceWorkspaceId?.toLowerCase() === workspace.id.toLowerCase()
              ? items.find((item) => item.id.toLowerCase() === summary.sourceItemId?.toLowerCase())
              : undefined;
          onEvent({
            kind: connection ? "match" : "unconfirmed",
            row: { workspace, job, sourceItem, summary, activity, connection },
          });
        }
      }
      checkActive();
      onEvent({ kind: "progress", scanned: ++scanned, total });
    }
  };

  checkActive();
  signal.addEventListener("abort", abort);
  try {
    onEvent({ kind: "progress", scanned: 0, total });
    await Promise.all(Array.from({ length: Math.min(concurrency, total) }, worker));
    checkActive();
  } finally {
    signal.removeEventListener("abort", abort);
  }
};

export const findDuplicate = (
  rows: CopyJobRow[],
  source: { workspaceId: string; itemId: string; schema?: string; table: string },
): CopyJobRow | undefined =>
  rows.find(
    ({ summary, activity }) =>
      summary.sourceWorkspaceId?.toLowerCase() === source.workspaceId.toLowerCase() &&
      summary.sourceItemId?.toLowerCase() === source.itemId.toLowerCase() &&
      activity.table === source.table &&
      (activity.schema ?? "") === (source.schema ?? ""),
  );
