import {
  Button,
  Dropdown,
  Field,
  Input,
  Link,
  MessageBar,
  MessageBarBody,
  Option,
  Spinner,
  Switch,
  Text,
} from "@fluentui/react-components";
import { CheckmarkCircle16Filled, Circle16Regular, DismissCircle16Filled } from "@fluentui/react-icons";
import { CosmosFluentProvider } from "Explorer/Theme/ThemeUtil";
import { t } from "Localization/t";
import {
  acquireToken,
  FabricAuthenticationRequiredError,
  FabricWorkspace,
  getFabricEndpoints,
} from "Utils/FabricWorkspaces";
import {
  FabricConnection,
  FabricItem,
  listConnections,
  listItems,
  listOneLakeTables,
  OneLakeTable,
} from "Utils/ReverseEtlApi";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { CopyJobDraftV1, discardDraft, saveDraft } from "./copyJobDraft";
import { CopyJobRow, findDuplicate, scanCopyJobs } from "./copyJobScan";
import {
  connectionName,
  CopyJobNameInUseError,
  findReusableConnection,
  OperationStatus,
  runCreateCopyJob,
} from "./createCopyJobFlow";
import { ContainerTarget } from "./types";
import { loadEligibility, WorkspaceEligibility } from "./workspaceEligibility";

export interface CreateCopyJobPanelProps {
  target: ContainerTarget;
  accountName: string;
  existingRows: CopyJobRow[];
  draft?: CopyJobDraftV1;
  onCreateStarted?: () => void;
  onFinished: (result: { copyJobId?: string; viewJob: boolean }) => void;
}

const COPY_JOB_DESCRIPTION = "Created by Azure Cosmos DB Data Explorer.";
const reasons = {
  personal: "reverseEtl.create.reasonPersonal",
  viewer: "reverseEtl.create.reasonViewer",
  noIdentityNotAdmin: "reverseEtl.create.reasonNoIdentity",
  cannotGrantAccess: "reverseEtl.create.reasonCannotGrant",
} as const;
const operations = [
  ["identity", "reverseEtl.create.opIdentity"],
  ["access", "reverseEtl.create.opAccess"],
  ["connection", "reverseEtl.create.opConnection"],
  ["copyJob", "reverseEtl.create.opCopyJob"],
  ["run", "reverseEtl.create.opRun"],
] as const;

const describeError = (error: unknown): string => (error instanceof Error ? error.message : String(error));

// Each cascading lookup owns its loading state and cancels its previous request on reselection.
const useLookup = <T,>() => {
  const controller = useRef<AbortController>();
  const [state, setState] = useState<{ loading?: boolean; value?: T; error?: unknown }>({});
  useEffect(() => () => controller.current?.abort(), []);
  const load = useCallback(async (request: (signal: AbortSignal) => Promise<T>) => {
    controller.current?.abort();
    controller.current = new AbortController();
    const { signal } = controller.current;
    setState({ loading: true });
    try {
      const value = await request(signal);
      if (!signal.aborted) {
        setState({ loading: false, value });
      }
    } catch (error) {
      if (!signal.aborted) {
        setState({ error });
      }
    }
  }, []);
  return { ...state, load };
};

const lookupError = (error: unknown, reload: (authorize: boolean) => void) => {
  const authorize = error instanceof FabricAuthenticationRequiredError;
  return error === undefined ? null : (
    <div role="alert">
      {describeError(error)}{" "}
      <Button size="small" onClick={() => reload(authorize)}>
        {authorize ? t("reverseEtl.checks.authorize") : t("common.retry")}
      </Button>
    </div>
  );
};

const fieldLabel = (children: string) => ({ children, style: { padding: 0, whiteSpace: "normal" } });
const tableName = ({ schema, name }: OneLakeTable) => (schema ? `${schema}.${name}` : name);
type SourceItem = FabricItem & { type: "Lakehouse" | "Warehouse" };

export const CreateCopyJobPanel: React.FC<CreateCopyJobPanelProps> = ({
  target,
  accountName,
  existingRows,
  draft,
  onCreateStarted,
  onFinished,
}) => {
  const [stepIndex, setStepIndex] = useState(0);
  const [workspaces, setWorkspaces] = useState<FabricWorkspace[]>([]);
  const [results, setResults] = useState<Partial<Record<string, WorkspaceEligibility>>>({});
  const { load: loadWorkspaces, ...workspaceLookup } = useLookup<void>();
  const items = useLookup<FabricItem[]>();
  const tables = useLookup<OneLakeTable[]>();
  const connections = useLookup<FabricConnection[]>();
  const [workspace, setWorkspace] = useState<FabricWorkspace>();
  const [item, setItem] = useState<SourceItem>();
  const [table, setTable] = useState<OneLakeTable>();
  const [displayName, setDisplayName] = useState(draft?.job?.displayName ?? "");
  const [runAfterCreation, setRunAfterCreation] = useState(draft?.job?.runAfterCreation ?? true);
  const [scanDuplicate, setScanDuplicate] = useState<CopyJobRow>();
  const [statuses, setStatuses] = useState<Partial<Record<OperationStatus["id"], OperationStatus>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [success, setSuccess] = useState(false);
  const [copyJobId, setCopyJobId] = useState(draft?.copyJobId);
  const draftIdActive = useRef(!!draft?.source && !!draft.copyJobId);
  const [resumeStage, setResumeStage] = useState<"workspace" | "items" | "tables" | "create">(
    draft?.source ? "workspace" : undefined,
  );
  const [resumeMessage, setResumeMessage] = useState<string>();
  const resumedCreate = useRef(false);
  const withoutCurrentJob = (rows: CopyJobRow[]) =>
    rows.filter((row) => row.job.id.toLowerCase() !== copyJobId?.toLowerCase());
  const createRequest = useRef<AbortController>();
  useEffect(() => () => createRequest.current?.abort(), []);

  const checkWorkspaces = useCallback(
    (authorize = false) =>
      loadWorkspaces(async (signal) => {
        setResults({});
        setWorkspaces([]);
        const token = authorize ? await acquireToken("fabric", true) : await acquireToken("fabric");
        await loadEligibility(
          token,
          target,
          (result) => {
            if (!signal.aborted) {
              setResults((current) => ({ ...current, [result.workspace.id]: result }));
            }
          },
          signal,
          undefined,
          (all) => !signal.aborted && setWorkspaces(all),
        );
      }),
    [loadWorkspaces, target],
  );
  useEffect(() => {
    void checkWorkspaces();
  }, [checkWorkspaces]);

  const selectWorkspace = (next: FabricWorkspace, authorize = false) => {
    if (draftIdActive.current && next.id.toLowerCase() !== draft.source.workspaceId.toLowerCase()) {
      draftIdActive.current = false;
      setCopyJobId(undefined);
    }
    setWorkspace(next);
    setItem(undefined);
    setTable(undefined);
    if (!draft?.job) {
      setDisplayName("");
    }
    setScanDuplicate(undefined);
    void items.load(async (signal) =>
      listItems(authorize ? await acquireToken("fabric", true) : await acquireToken("fabric"), next.id, signal),
    );
  };
  const selectItem = (next: SourceItem, authorize = false) => {
    if (!workspace) {
      return;
    }
    if (draftIdActive.current && next.id.toLowerCase() !== draft.source.itemId.toLowerCase()) {
      draftIdActive.current = false;
      setCopyJobId(undefined);
    }
    setItem(next);
    setTable(undefined);
    if (!draft?.job) {
      setDisplayName("");
    }
    setScanDuplicate(undefined);
    void tables.load(async (signal) => {
      const token = authorize ? await acquireToken("storage", true) : await acquireToken("storage");
      return (await listOneLakeTables(token, workspace.id, next.id, signal)).tables;
    });
  };
  const checkConnections = (authorize = false) =>
    connections.load(async (signal) =>
      listConnections(authorize ? await acquireToken("fabric", true) : await acquireToken("fabric"), signal),
    );

  useEffect(() => {
    const saved = draft?.source;
    if (!saved) {
      return;
    }
    if (resumeStage === "workspace" && workspaceLookup.loading === false) {
      const savedWorkspace = workspaces.find((ws) => ws.id.toLowerCase() === saved.workspaceId.toLowerCase());
      if (!savedWorkspace) {
        setResumeMessage(t("reverseEtl.resume.workspaceGone", { workspace: saved.workspaceName }));
        setResumeStage(undefined);
        return;
      }
      const result = results[savedWorkspace.id];
      if (!result) {
        return;
      }
      const reason =
        result.error !== undefined
          ? t("reverseEtl.create.workspaceError", { message: describeError(result.error) })
          : result.reason && t(reasons[result.reason]);
      if (reason) {
        setResumeMessage(t("reverseEtl.resume.workspaceUnusable", { reason }));
        setResumeStage(undefined);
        return;
      }
      selectWorkspace(savedWorkspace);
      setResumeStage("items");
    } else if (resumeStage === "items" && items.loading === false) {
      const savedItem = items.value?.find(
        (candidate): candidate is SourceItem =>
          candidate.id.toLowerCase() === saved.itemId.toLowerCase() &&
          (candidate.type === "Lakehouse" || candidate.type === "Warehouse"),
      );
      if (!savedItem) {
        setResumeMessage(t("reverseEtl.resume.itemGone", { item: saved.itemName }));
        setResumeStage(undefined);
        return;
      }
      selectItem(savedItem);
      setResumeStage("tables");
    } else if (resumeStage === "tables" && tables.loading === false) {
      const savedTable = tables.value?.find(
        (candidate) => (candidate.schema ?? "") === (saved.schema ?? "") && candidate.name === saved.table,
      );
      if (!savedTable) {
        setResumeMessage(
          t("reverseEtl.resume.tableGone", {
            table: saved.schema ? `${saved.schema}.${saved.table}` : saved.table,
            item: saved.itemName,
          }),
        );
        setResumeStage(undefined);
        return;
      }
      setTable(savedTable);
      setDisplayName(draft.job?.displayName ?? `cosmos-${target.containerId}-${savedTable.name}`);
      if (findDuplicate(withoutCurrentJob(existingRows), saved)) {
        setResumeStage(undefined);
      } else if (draft.copyJobId) {
        setStepIndex(3);
        setResumeStage("create");
      } else {
        setStepIndex(2);
        setResumeStage(undefined);
        void checkConnections();
      }
    }
  }, [
    resumeStage,
    draft,
    copyJobId,
    workspaceLookup.loading,
    workspaces,
    results,
    items.loading,
    items.value,
    tables.loading,
    tables.value,
  ]);

  const source =
    workspace && item && table
      ? {
          workspaceId: workspace.id,
          workspaceName: workspace.displayName,
          itemId: item.id,
          itemName: item.displayName,
          itemType: item.type,
          schema: table.schema,
          table: table.name,
        }
      : undefined;
  const destination = { accountId: target.accountId, databaseId: target.databaseId, containerId: target.containerId };
  const writeDraft = (step: CopyJobDraftV1["step"], id = copyJobId) =>
    saveDraft({
      destination,
      source,
      job: source ? { displayName, runAfterCreation } : undefined,
      step,
      copyJobId: id,
    });
  const duplicate =
    (scanDuplicate?.job.id.toLowerCase() !== copyJobId?.toLowerCase() ? scanDuplicate : undefined) ??
    (source && findDuplicate(withoutCurrentJob(existingRows), source));
  const duplicateMessage = duplicate && (
    <div role="alert">
      {t("reverseEtl.create.duplicate", { name: duplicate.job.displayName })}{" "}
      <Link
        href={`${getFabricEndpoints().portal}/groups/${duplicate.workspace.id}/copyjobs/${duplicate.job.id}`}
        target="_blank"
        rel="noopener noreferrer"
      >
        {t("reverseEtl.copyJobs.openInFabric")}
      </Link>
    </div>
  );
  const sourceItems =
    items.value?.filter((i): i is SourceItem => i.type === "Lakehouse" || i.type === "Warehouse") ?? [];
  const nameInUse = items.value?.some((i) => i.displayName === displayName);
  const eligibility = workspace && results[workspace.id];
  const changes: string[] = [];
  if (eligibility && connections.value) {
    if (!eligibility.identity) {
      changes.push(t("reverseEtl.create.changeIdentity", { workspace: eligibility.workspace.displayName }));
    }
    if (!eligibility.identityCanWrite) {
      changes.push(t("reverseEtl.create.changeAccess"));
    }
    if (!findReusableConnection(connections.value, target, accountName, eligibility.workspace.displayName)) {
      const name = connectionName(accountName, eligibility.workspace.displayName);
      changes.push(t("reverseEtl.create.changeConnection", { name }));
    }
  }

  const moveTo = (index: number) => {
    const key = steps[index].key;
    writeDraft(key);
    setError(undefined);
    setStepIndex(index);
    if (key === "review") {
      void checkConnections();
    }
  };

  const create = async () => {
    if (busy || !workspace || !item || !table || !source) {
      return;
    }
    createRequest.current = new AbortController();
    const { signal } = createRequest.current;
    setBusy(true);
    setError(undefined);
    try {
      if (steps[stepIndex].key === "review") {
        const matches: CopyJobRow[] = [];
        await scanCopyJobs(
          await acquireToken("fabric"),
          target,
          (event) => {
            if (event.kind === "match") {
              matches.push(event.row);
            } else if (event.kind === "workspaceFailed") {
              throw event.error;
            }
          },
          signal,
          undefined,
          workspace.id,
        );
        if (signal.aborted) {
          return;
        }
        const match = findDuplicate(withoutCurrentJob(matches), source);
        if (match) {
          setScanDuplicate(match);
          return;
        }
        moveTo(stepIndex + 1);
      } else {
        setStatuses({});
        writeDraft("progress");
      }
      onCreateStarted?.();
      const result = await runCreateCopyJob(
        () => acquireToken("fabric"),
        {
          target,
          accountName,
          workspace,
          sourceItem: { id: item.id, type: item.type },
          table,
          displayName,
          description: COPY_JOB_DESCRIPTION,
          runAfterCreation,
          copyJobId,
        },
        (status) => {
          if (!signal.aborted) {
            setStatuses((current) => ({ ...current, [status.id]: status }));
          }
        },
        (id) => {
          if (!signal.aborted) {
            draftIdActive.current = false;
            setCopyJobId(id);
            writeDraft("progress", id);
          }
        },
        signal,
      );
      if (!signal.aborted) {
        setCopyJobId(result.copyJobId);
        discardDraft(destination);
        setSuccess(true);
      }
    } catch (err) {
      if (!signal.aborted) {
        setError(err);
      }
    } finally {
      if (!signal.aborted) {
        setBusy(false);
      }
    }
  };

  const authorize = async () => {
    const signal = createRequest.current?.signal;
    setBusy(true);
    try {
      await acquireToken("fabric", true);
      if (!signal?.aborted) {
        setError(undefined);
      }
    } catch (authError) {
      if (!signal?.aborted) {
        setError(authError);
      }
    } finally {
      if (!signal?.aborted) {
        setBusy(false);
      }
    }
  };
  const creationError = (err: unknown) => (
    <span role="alert">
      {err instanceof CopyJobNameInUseError
        ? t("reverseEtl.create.nameConflict", { name: displayName })
        : describeError(err)}{" "}
      {err === error && err instanceof FabricAuthenticationRequiredError && (
        <Button size="small" disabled={busy} onClick={authorize}>
          {t("reverseEtl.checks.authorize")}
        </Button>
      )}
    </span>
  );

  const renderSource = () => (
    <>
      <Field label={fieldLabel(t("reverseEtl.copyJobs.workspace"))}>
        <Dropdown
          inlinePopup
          value={workspace?.displayName ?? ""}
          selectedOptions={workspace ? [workspace.id] : []}
          disabled={!workspaces.length}
          onOptionSelect={(_, data) => {
            const next = data.optionValue && results[data.optionValue];
            if (next && !next.reason && next.error === undefined) {
              setResumeStage(undefined);
              setResumeMessage(undefined);
              selectWorkspace(next.workspace);
            }
          }}
        >
          {workspaces.map((ws) => {
            const result = results[ws.id];
            const reason =
              result?.error !== undefined
                ? t("reverseEtl.create.workspaceError", { message: describeError(result.error) })
                : result?.reason && t(reasons[result.reason]);
            return (
              <Option key={ws.id} value={ws.id} text={ws.displayName} disabled={!result || !!reason}>
                <div>
                  {ws.displayName}
                  {reason && (
                    <Text block size={200}>
                      {reason}
                    </Text>
                  )}
                </div>
                {!result && <Spinner size="extra-tiny" />}
              </Option>
            );
          })}
        </Dropdown>
      </Field>
      {workspaceLookup.loading && <Spinner size="tiny" />}
      {lookupError(workspaceLookup.error, checkWorkspaces)}
      {workspace && (
        <>
          <Field label={fieldLabel(t("reverseEtl.create.item"))}>
            <Dropdown
              inlinePopup
              disabled={!sourceItems.length}
              value={item?.displayName ?? ""}
              selectedOptions={item ? [item.id] : []}
              onOptionSelect={(_, data) => {
                const next = sourceItems.find((i) => i.id === data.optionValue);
                if (next) {
                  setResumeStage(undefined);
                  setResumeMessage(undefined);
                  selectItem(next);
                }
              }}
            >
              {sourceItems.map((i) => (
                <Option key={i.id} value={i.id}>
                  {i.displayName}
                </Option>
              ))}
            </Dropdown>
          </Field>
          {items.loading && <Spinner size="tiny" />}
          {lookupError(items.error, (authorize) => selectWorkspace(workspace, authorize))}
        </>
      )}
      {item && (
        <>
          <Field label={fieldLabel(t("reverseEtl.create.table"))}>
            <Dropdown
              inlinePopup
              disabled={!tables.value?.length}
              value={table ? tableName(table) : ""}
              selectedOptions={table ? [String(tables.value?.indexOf(table))] : []}
              onOptionSelect={(_, data) => {
                const next = tables.value?.[Number(data.optionValue)];
                if (next) {
                  setResumeStage(undefined);
                  setResumeMessage(undefined);
                  if (
                    draftIdActive.current &&
                    ((next.schema ?? "") !== (draft.source.schema ?? "") || next.name !== draft.source.table)
                  ) {
                    draftIdActive.current = false;
                    setCopyJobId(undefined);
                  }
                  setTable(next);
                  if (!draft?.job) {
                    setDisplayName(`cosmos-${target.containerId}-${next.name}`);
                  }
                  setScanDuplicate(undefined);
                }
              }}
            >
              {tables.value?.map((row, i) => (
                <Option key={i} value={String(i)}>
                  {tableName(row)}
                </Option>
              ))}
            </Dropdown>
          </Field>
          {tables.loading && <Spinner size="tiny" />}
          {lookupError(tables.error, (authorize) => selectItem(item, authorize))}
        </>
      )}
      {duplicateMessage}
    </>
  );
  const renderJob = () => (
    <>
      <Field
        label={fieldLabel(t("reverseEtl.create.jobName"))}
        validationMessage={nameInUse ? t("reverseEtl.create.nameInUse", { name: displayName }) : undefined}
      >
        <Input value={displayName} onChange={(_, data) => setDisplayName(data.value)} />
      </Field>
      <Switch
        label={fieldLabel(t("reverseEtl.create.runAfterCreation"))}
        checked={runAfterCreation}
        onChange={(_, data) => setRunAfterCreation(data.checked)}
      />
    </>
  );
  const renderReview = () => (
    <>
      <section>
        <h3>{t("reverseEtl.copyJobs.source")}</h3>
        {workspace?.displayName} / {item?.displayName} / {table && tableName(table)}
      </section>
      <section>
        <h3>{t("reverseEtl.create.destination")}</h3>
        {t("reverseEtl.create.destinationValue", { database: target.databaseId, container: target.containerId })}
      </section>
      <section>
        <h3>{t("reverseEtl.create.changes")}</h3>
        {connections.loading && <Spinner size="tiny" />}
        {lookupError(connections.error, checkConnections)}
        {connections.value &&
          (changes.length ? (
            <ul>
              {changes.map((change) => (
                <li key={change}>{change}</li>
              ))}
            </ul>
          ) : (
            t("reverseEtl.create.noChanges")
          ))}
      </section>
      <section>
        <h3>{t("reverseEtl.create.stepJob")}</h3>
        <Text block>{displayName}</Text>
        {runAfterCreation ? t("reverseEtl.create.runs") : t("reverseEtl.create.doesNotRun")}
      </section>
      {duplicateMessage}
      {error !== undefined && creationError(error)}
      {busy && <Spinner size="tiny" />}
    </>
  );
  const renderProgress = () => (
    <div aria-live="polite">
      {operations.map(([id, label]) => {
        const status = statuses[id];
        const state = status?.state;
        return (
          <div key={id} style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
            {state === "running" ? (
              <Spinner size="extra-tiny" />
            ) : state === "failed" ? (
              <DismissCircle16Filled aria-label={t("reverseEtl.checks.failed")} />
            ) : state === "done" || state === "alreadyDone" ? (
              <CheckmarkCircle16Filled aria-label={t("reverseEtl.checks.succeeded")} />
            ) : (
              <Circle16Regular />
            )}
            <Text>{t(label)}</Text>
            {state === "alreadyDone" && <Text>{t("reverseEtl.create.alreadyInPlace")}</Text>}
            {state === "skipped" && <Text>{t("reverseEtl.create.notRequested")}</Text>}
            {state === "failed" && creationError(status?.error)}
          </div>
        );
      })}
      {error !== undefined && !operations.some(([id]) => statuses[id]?.error === error) && creationError(error)}
    </div>
  );
  const steps: { key: CopyJobDraftV1["step"]; label: string; content: () => JSX.Element; canContinue: boolean }[] = [
    {
      key: "source",
      label: t("reverseEtl.copyJobs.source"),
      content: renderSource,
      canContinue: !!source && !!eligibility && !eligibility.reason && eligibility.error === undefined && !duplicate,
    },
    {
      key: "job",
      label: t("reverseEtl.create.stepJob"),
      content: renderJob,
      canContinue: !!displayName.trim() && !nameInUse,
    },
    {
      key: "review",
      label: t("reverseEtl.create.stepReview"),
      content: renderReview,
      canContinue: !!connections.value && !duplicate,
    },
    { key: "progress", label: t("common.create"), content: renderProgress, canContinue: false },
  ];
  const current = steps[stepIndex];
  const reviewing = current.key === "review";
  const progress = current.key === "progress";
  const createLabel = runAfterCreation ? t("reverseEtl.create.createAndRun") : t("common.create");
  useEffect(() => {
    if (resumeStage === "create" && !resumedCreate.current) {
      resumedCreate.current = true;
      setResumeStage(undefined);
      void create();
    }
  }, [resumeStage]);
  return (
    <CosmosFluentProvider className="panelFormWrapper">
      <div className="panelMainContent" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {resumeMessage && (
          <MessageBar intent="warning">
            <MessageBarBody>{resumeMessage}</MessageBarBody>
          </MessageBar>
        )}
        <ol style={{ display: "flex", gap: 36, paddingLeft: 20 }}>
          {steps.map((step) => (
            <li
              key={step.key}
              aria-current={step === current ? "step" : undefined}
              style={{ fontWeight: step === current ? 600 : undefined }}
            >
              {step.label}
            </li>
          ))}
        </ol>
        {current.content()}
      </div>
      <div className="panelFooter" style={{ display: "flex", gap: 8 }}>
        {!progress && (
          <Button
            appearance="primary"
            disabled={!current.canContinue || busy || !!resumeStage}
            onClick={reviewing ? create : () => moveTo(stepIndex + 1)}
          >
            {reviewing ? createLabel : t("common.next")}
          </Button>
        )}
        {progress &&
          !busy &&
          (success ? (
            <Button appearance="primary" onClick={() => onFinished({ copyJobId, viewJob: true })}>
              {t("reverseEtl.create.viewJob")}
            </Button>
          ) : (
            <Button appearance="primary" onClick={create}>
              {t("common.retry")}
            </Button>
          ))}
        {!progress || busy ? (
          <>
            <Button disabled={!stepIndex || busy} onClick={() => moveTo(stepIndex - 1)}>
              {t("common.previous")}
            </Button>
            <Button disabled={busy} onClick={() => onFinished({ viewJob: false })}>
              {t("common.cancel")}
            </Button>
          </>
        ) : (
          <Button onClick={() => onFinished({ copyJobId, viewJob: false })}>{t("common.close")}</Button>
        )}
      </div>
    </CosmosFluentProvider>
  );
};
