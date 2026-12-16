import { AppStateComponentNames, deleteState, loadState, saveState } from "Shared/AppStatePersistenceUtility";

export interface CopyJobDraftV1 {
  version: 1;
  destination: { accountId: string; databaseId: string; containerId: string };
  source?: {
    workspaceId: string;
    workspaceName: string;
    itemId: string;
    itemName: string;
    itemType: "Lakehouse" | "Warehouse";
    schema: string;
    table: string;
  };
  job?: { displayName: string; runAfterCreation: boolean };
  copyJobId?: string;
  step: "source" | "job" | "review" | "progress";
  updatedAt: string;
}

export type CopyJobDraftInput = Omit<CopyJobDraftV1, "version" | "updatedAt">;

export const loadDraft = (destination: CopyJobDraftV1["destination"]): CopyJobDraftV1 | undefined => {
  const stored = loadState({
    componentName: AppStateComponentNames.ReverseEtlCopyJobDraft,
    globalAccountName: destination.accountId,
    databaseName: destination.databaseId,
    containerName: destination.containerId,
  });
  if (!stored || typeof stored !== "object") {
    return undefined;
  }

  const draft = stored as CopyJobDraftV1;
  if (draft.version !== 1 || typeof draft.updatedAt !== "string") {
    return undefined;
  }

  const updatedAt = Date.parse(draft.updatedAt);
  if (Number.isNaN(updatedAt) || Date.now() - updatedAt > 7 * 24 * 60 * 60 * 1000) {
    discardDraft(destination);
    return undefined;
  }
  return draft;
};

export const saveDraft = (draft: CopyJobDraftInput): void => {
  saveState(
    {
      componentName: AppStateComponentNames.ReverseEtlCopyJobDraft,
      globalAccountName: draft.destination.accountId,
      databaseName: draft.destination.databaseId,
      containerName: draft.destination.containerId,
    },
    { ...draft, version: 1, updatedAt: new Date().toISOString() },
  );
};

export const discardDraft = (destination: CopyJobDraftV1["destination"]): void => {
  deleteState({
    componentName: AppStateComponentNames.ReverseEtlCopyJobDraft,
    globalAccountName: destination.accountId,
    databaseName: destination.databaseId,
    containerName: destination.containerId,
  });
};
