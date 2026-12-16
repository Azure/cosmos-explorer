import { AppStateComponentNames, loadState, saveState } from "Shared/AppStatePersistenceUtility";
import { CopyJobDraftInput, discardDraft, loadDraft, saveDraft } from "./copyJobDraft";

describe("copyJobDraft", () => {
  const destination = { accountId: "account", databaseId: "database", containerId: "container" };
  const path = {
    componentName: AppStateComponentNames.ReverseEtlCopyJobDraft,
    globalAccountName: destination.accountId,
    databaseName: destination.databaseId,
    containerName: destination.containerId,
  };
  const draft: CopyJobDraftInput = {
    destination,
    source: {
      workspaceId: "workspace",
      workspaceName: "workspace name",
      itemId: "item",
      itemName: "item name",
      itemType: "Lakehouse",
      schema: "dbo",
      table: "orders",
    },
    job: { displayName: "job", runAfterCreation: true },
    copyJobId: "job-id",
    step: "review",
  };
  const now = new Date("2026-12-16T12:00:00.000Z");
  const week = 7 * 24 * 60 * 60 * 1000;

  beforeEach(() => {
    localStorage.clear();
    jest.useFakeTimers().setSystemTime(now);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("saves and loads a draft", () => {
    saveDraft(draft);

    expect(loadDraft(destination)).toEqual({ ...draft, version: 1, updatedAt: now.toISOString() });
  });

  it("returns undefined for a missing draft", () => {
    expect(loadDraft(destination)).toBeUndefined();
  });

  it("deletes drafts older than seven days", () => {
    saveState(path, { ...draft, version: 1, updatedAt: new Date(now.getTime() - week - 1).toISOString() });

    expect(loadDraft(destination)).toBeUndefined();
    expect(loadState(path)).toBeUndefined();
  });

  it("keeps a draft exactly seven days old", () => {
    const stored = { ...draft, version: 1, updatedAt: new Date(now.getTime() - week).toISOString() };
    saveState(path, stored);

    expect(loadDraft(destination)).toEqual(stored);
  });

  it("deletes a draft with an unparsable timestamp", () => {
    saveState(path, { ...draft, version: 1, updatedAt: "invalid" });

    expect(loadDraft(destination)).toBeUndefined();
    expect(loadState(path)).toBeUndefined();
  });

  it("ignores unsupported versions and malformed values", () => {
    for (const stored of [null, "draft", { version: 2, updatedAt: now.toISOString() }, { version: 1 }]) {
      saveState(path, stored);
      expect(loadDraft(destination)).toBeUndefined();
      expect(loadState(path)).toEqual(stored);
    }
  });

  it("keeps drafts for different containers separate", () => {
    const otherDestination = { ...destination, containerId: "other-container" };
    const otherDraft: CopyJobDraftInput = { destination: otherDestination, step: "source" };
    saveDraft(draft);
    saveDraft(otherDraft);

    expect(loadDraft(destination)).toEqual({ ...draft, version: 1, updatedAt: now.toISOString() });
    expect(loadDraft(otherDestination)).toEqual({ ...otherDraft, version: 1, updatedAt: now.toISOString() });
  });

  it("discards a draft", () => {
    saveDraft(draft);
    discardDraft(destination);

    expect(loadDraft(destination)).toBeUndefined();
    expect(loadState(path)).toBeUndefined();
  });
});
