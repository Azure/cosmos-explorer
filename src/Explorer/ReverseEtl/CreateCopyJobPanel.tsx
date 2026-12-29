import {
  Body1,
  Body1Strong,
  Breadcrumb,
  BreadcrumbButton,
  BreadcrumbDivider,
  BreadcrumbItem,
  Button,
  Caption1,
  Card,
  CardHeader,
  Dropdown,
  Field,
  Input,
  Link,
  makeStyles,
  mergeClasses,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  Option,
  Spinner,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableCellLayout,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
  Toolbar,
  ToolbarGroup,
  tokens,
} from "@fluentui/react-components";
import {
  AddCircleRegular,
  ArrowClockwiseRegular,
  CheckmarkCircleFilled,
  CircleHintFilled,
  CircleRegular,
  DatabaseRegular,
  DocumentTableRegular,
  EditRegular,
  ErrorCircleFilled,
  OpenRegular,
  PersonKeyRegular,
  PlayRegular,
  PlugConnectedRegular,
  SettingsRegular,
  ShieldKeyholeRegular,
  WrenchRegular,
} from "@fluentui/react-icons";
import { CosmosFluentProvider } from "Explorer/Theme/ThemeUtil";
import { t } from "Localization/t";
import { ARMError } from "Utils/arm/request";
import { acquireToken, FabricAuthenticationRequiredError, FabricWorkspace, fabricLinks } from "Utils/FabricWorkspaces";
import { logConsoleInfo } from "Utils/NotificationConsoleUtils";
import {
  FabricConnection,
  FabricItem,
  listConnections,
  listItems,
  listOneLakeTables,
  OneLakeTable,
} from "Utils/ReverseEtlApi";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CopyJobDraftV1, discardDraft, saveDraft } from "./copyJobDraft";
import { CopyJobRow, findDuplicate, scanCopyJobs } from "./copyJobScan";
import {
  connectionName,
  connectionUserName,
  CopyJobNameInUseError,
  findReusableConnection,
  OperationStatus,
  runCreateCopyJob,
} from "./createCopyJobFlow";
import { ContainerTarget } from "./types";
import { reportError } from "./reportError";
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
const LEARN_MORE_URL = "https://learn.microsoft.com/fabric/data-factory/what-is-copy-job";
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
const statusLabels = {
  pending: "reverseEtl.create.statusPending",
  running: "reverseEtl.create.statusRunning",
  done: "reverseEtl.create.statusDone",
  alreadyDone: "reverseEtl.create.alreadyInPlace",
  skipped: "reverseEtl.create.notRequested",
  failed: "reverseEtl.create.statusFailed",
} as const;

const useStyles = makeStyles({
  content: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalL },
  description: { color: tokens.colorNeutralForeground2 },
  footer: {
    boxSizing: "border-box",
    justifyContent: "space-between",
    padding: `${tokens.spacingVerticalL} ${tokens.spacingHorizontalXXL}`,
    width: "100%",
  },
  previousAction: { marginLeft: tokens.spacingHorizontalS },
  stack: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalM },
  pickerRow: { display: "flex", alignItems: "center", gap: tokens.spacingHorizontalXS },
  picker: { flexGrow: 1, minWidth: 0 },
  details: {
    display: "grid",
    gridTemplateColumns: "max-content 1fr",
    columnGap: tokens.spacingHorizontalL,
    rowGap: tokens.spacingVerticalXS,
  },
  change: { display: "flex", alignItems: "center", gap: tokens.spacingHorizontalS },
  failure: { display: "flex", flexDirection: "column", alignItems: "flex-start", gap: tokens.spacingVerticalXS },
  progressSpinner: { marginLeft: tokens.spacingHorizontalXXS },
  runAfterCreation: {
    alignItems: "center",
    cursor: "pointer",
    display: "inline-flex",
    gap: tokens.spacingHorizontalS,
    padding: 0,
    whiteSpace: "normal",
    width: "max-content",
  },
  done: { color: tokens.colorPaletteGreenForeground1 },
  error: { color: tokens.colorPaletteRedForeground1 },
});

const describeError = (error: unknown): string => (error instanceof Error ? error.message : String(error));
// Data Explorer's Azure (ARM) token is refreshed by its host page, not by Fabric authorization.
const isAzureSignInExpired = (error: unknown): boolean =>
  error instanceof ARMError &&
  (error.code === "ExpiredAuthenticationToken" || error.code === "InvalidAuthenticationToken");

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
        reportError(t("reverseEtl.copyJobs.newCopyJob"), error);
        setState({ error });
      }
    }
  }, []);
  return { ...state, load };
};

const lookupError = (error: unknown, reload: (authorize: boolean) => void) => {
  const authorize = error instanceof FabricAuthenticationRequiredError;
  return error === undefined ? null : (
    <MessageBar intent="error" layout="multiline">
      <MessageBarBody>{describeError(error)}</MessageBarBody>
      <MessageBarActions>
        <Button size="small" onClick={() => reload(authorize)}>
          {authorize ? t("reverseEtl.checks.authorize") : t("common.retry")}
        </Button>
      </MessageBarActions>
    </MessageBar>
  );
};

const fieldLabel = (children: string) => ({ children, style: { padding: 0, whiteSpace: "normal" } });
const tableName = ({ schema, name }: Pick<OneLakeTable, "schema" | "name">) => (schema ? `${schema}.${name}` : name);
type SourceItem = FabricItem & { type: "Lakehouse" | "Warehouse" };

export const CreateCopyJobPanel: React.FC<CreateCopyJobPanelProps> = ({
  target,
  accountName,
  existingRows,
  draft,
  onCreateStarted,
  onFinished,
}) => {
  const styles = useStyles();
  const [stepIndex, setStepIndex] = useState(0);
  const [workspaces, setWorkspaces] = useState<FabricWorkspace[]>([]);
  const [results, setResults] = useState<Partial<Record<string, WorkspaceEligibility>>>({});
  const { load: loadWorkspaces, ...workspaceLookup } = useLookup<void>();
  const { load: loadItemLookup, ...items } = useLookup<FabricItem[]>();
  const { load: loadTableLookup, ...tables } = useLookup<OneLakeTable[]>();
  const connections = useLookup<FabricConnection[]>();
  const [connectionUser, setConnectionUser] = useState<string>();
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
              if (result.error !== undefined) {
                reportError(`${t("reverseEtl.copyJobs.newCopyJob")}: ${result.workspace.displayName}`, result.error);
              }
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

  const loadItems = useCallback(
    (next: FabricWorkspace, authorize = false) =>
      loadItemLookup(async (signal) =>
        listItems(authorize ? await acquireToken("fabric", true) : await acquireToken("fabric"), next.id, signal),
      ),
    [loadItemLookup],
  );
  const loadTables = useCallback(
    (inWorkspace: FabricWorkspace, next: SourceItem, authorize = false) =>
      loadTableLookup(async (signal) => {
        const token = authorize ? await acquireToken("storage", true) : await acquireToken("storage");
        return (await listOneLakeTables(token, inWorkspace.id, next.id, signal)).tables;
      }),
    [loadTableLookup],
  );
  const selectWorkspace = useCallback(
    (next: FabricWorkspace, authorize = false) => {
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
      void loadItems(next, authorize);
    },
    [draft, loadItems],
  );
  const selectItem = useCallback(
    (next: SourceItem, authorize = false) => {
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
      void loadTables(workspace, next, authorize);
    },
    [draft, loadTables, workspace],
  );
  const checkConnections = (authorize = false) =>
    connections.load(async (signal) => {
      const token = authorize ? await acquireToken("fabric", true) : await acquireToken("fabric");
      setConnectionUser(connectionUserName(token));
      return listConnections(token, signal);
    });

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
        const savedStepIndex = draft.step === "source" ? 0 : draft.step === "job" ? 1 : 2;
        setStepIndex(savedStepIndex);
        setResumeStage(undefined);
        if (savedStepIndex === 2) {
          void checkConnections();
        }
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
      job: source ? { displayName: displayName.trim(), runAfterCreation } : undefined,
      step,
      copyJobId: id,
    });
  const duplicate =
    (scanDuplicate?.job.id.toLowerCase() !== copyJobId?.toLowerCase() ? scanDuplicate : undefined) ??
    (source && findDuplicate(withoutCurrentJob(existingRows), source));
  const duplicateMessage = duplicate && (
    <MessageBar intent="warning" layout="multiline">
      <MessageBarBody>
        {t("reverseEtl.create.duplicate", { name: duplicate.job.displayName })}{" "}
        <Link
          href={fabricLinks.copyJob(duplicate.workspace.id, duplicate.job.id)}
          target="_blank"
          rel="noopener noreferrer"
        >
          {t("reverseEtl.copyJobs.openInFabric")} <OpenRegular aria-hidden />
        </Link>
      </MessageBarBody>
    </MessageBar>
  );
  const sourceItems = useMemo(
    () => items.value?.filter((i): i is SourceItem => i.type === "Lakehouse" || i.type === "Warehouse") ?? [],
    [items.value],
  );
  const selectableWorkspaces = useMemo(
    () =>
      workspaces.filter((candidate) => {
        const result = results[candidate.id];
        return result && !result.reason && result.error === undefined;
      }),
    [results, workspaces],
  );
  useEffect(() => {
    if (
      !workspace &&
      !resumeStage &&
      workspaceLookup.loading === false &&
      workspaces.length > 0 &&
      workspaces.every((candidate) => results[candidate.id] !== undefined) &&
      selectableWorkspaces.length === 1
    ) {
      selectWorkspace(selectableWorkspaces[0]);
    }
  }, [workspace, resumeStage, workspaceLookup.loading, workspaces, results, selectableWorkspaces, selectWorkspace]);
  useEffect(() => {
    if (workspace && !item && !resumeStage && items.loading === false && sourceItems.length === 1) {
      selectItem(sourceItems[0]);
    }
  }, [workspace, item, resumeStage, items.loading, sourceItems, selectItem]);
  useEffect(() => {
    if (workspace && item && !table && !resumeStage && tables.loading === false && tables.value?.length === 1) {
      const onlyTable = tables.value[0];
      setTable(onlyTable);
      if (!draft?.job) {
        setDisplayName(`cosmos-${target.containerId}-${onlyTable.name}`);
      }
      setScanDuplicate(undefined);
    }
  }, [workspace, item, table, resumeStage, tables.loading, tables.value, draft, target.containerId]);
  const normalizedDisplayName = displayName.trim();
  const nameInUse = items.value?.some(
    (i) => i.displayName.trim().toLowerCase() === normalizedDisplayName.toLowerCase(),
  );
  const nameValidationMessage = !normalizedDisplayName
    ? t("reverseEtl.create.jobNameRequired")
    : normalizedDisplayName.length > 256
    ? t("reverseEtl.create.jobNameTooLong")
    : nameInUse
    ? t("reverseEtl.create.nameInUse", { name: normalizedDisplayName })
    : undefined;
  const eligibility = workspace && results[workspace.id];
  const changes: { icon: JSX.Element; text: string }[] = [];
  if (eligibility && connections.value) {
    if (!eligibility.identity) {
      changes.push({
        icon: <PersonKeyRegular />,
        text: t("reverseEtl.create.changeIdentity", { workspace: eligibility.workspace.displayName }),
      });
    }
    if (!eligibility.identityCanWrite) {
      changes.push({ icon: <ShieldKeyholeRegular />, text: t("reverseEtl.create.changeAccess") });
    }
    const reusable = findReusableConnection(
      connections.value,
      target,
      accountName,
      eligibility.workspace.displayName,
      connectionUser,
    );
    changes.push({
      icon: <PlugConnectedRegular />,
      text: reusable
        ? t("reverseEtl.create.reuseConnection", { name: reusable.displayName })
        : t("reverseEtl.create.changeConnection", {
            name: connectionName(accountName, eligibility.workspace.displayName, connectionUser),
          }),
    });
    changes.push({ icon: <AddCircleRegular />, text: t("reverseEtl.create.changeCopyJob", { name: displayName }) });
    if (runAfterCreation) {
      changes.push({ icon: <PlayRegular />, text: t("reverseEtl.create.changeRun") });
    }
  }

  const moveTo = (index: number) => {
    const key = steps[index].key;
    writeDraft(key);
    if (key === "review") {
      setDisplayName(normalizedDisplayName);
    }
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
          displayName: normalizedDisplayName,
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
        logConsoleInfo(t("reverseEtl.create.completed", { name: normalizedDisplayName }));
      }
    } catch (err) {
      if (!signal.aborted) {
        reportError(t("reverseEtl.copyJobs.newCopyJob"), err);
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
        reportError(t("reverseEtl.copyJobs.newCopyJob"), authError);
        setError(authError);
      }
    } finally {
      if (!signal?.aborted) {
        setBusy(false);
      }
    }
  };
  const errorText = (err: unknown) =>
    err instanceof CopyJobNameInUseError
      ? t("reverseEtl.create.nameConflict", { name: displayName })
      : isAzureSignInExpired(err)
      ? t("reverseEtl.create.azureSignInExpired")
      : describeError(err);
  const authorizeAction = (err: unknown) =>
    err === error && err instanceof FabricAuthenticationRequiredError ? (
      <Button size="small" disabled={busy} onClick={authorize}>
        {t("reverseEtl.checks.authorize")}
      </Button>
    ) : undefined;
  const creationError = (err: unknown) => {
    const action = authorizeAction(err);
    return (
      <MessageBar intent="error" layout="multiline">
        <MessageBarBody>{errorText(err)}</MessageBarBody>
        {action && <MessageBarActions>{action}</MessageBarActions>}
      </MessageBar>
    );
  };
  const loading = (label: string) => <Spinner size="tiny" labelPosition="after" label={label} />;
  const iconButton = (icon: JSX.Element, label: string, onClick: () => void, disabled?: boolean) => (
    <Button
      appearance="subtle"
      size="small"
      icon={icon}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    />
  );
  const externalLink = (href: string, text: string) => (
    <Link href={href} target="_blank" rel="noopener noreferrer">
      {text}
    </Link>
  );
  const renderDetails = (rows: [string, React.ReactNode][]) => (
    <div className={styles.details}>
      {rows.map(([label, value]) => (
        <React.Fragment key={label}>
          <Body1Strong>{label}</Body1Strong>
          <Body1>{value}</Body1>
        </React.Fragment>
      ))}
    </div>
  );
  const reviewCard = (icon: JSX.Element, title: string, body: React.ReactNode, action?: JSX.Element) => (
    <Card appearance="filled-alternative" size="small">
      <CardHeader image={icon} header={<Body1Strong>{title}</Body1Strong>} action={action} />
      {body}
    </Card>
  );

  const renderSource = () => (
    <>
      <Field label={fieldLabel(t("reverseEtl.copyJobs.workspace"))}>
        {(fieldProps) => (
          <div className={styles.pickerRow}>
            <Dropdown
              {...fieldProps}
              className={styles.picker}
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
                    {!result && (
                      <Spinner
                        size="extra-tiny"
                        labelPosition="after"
                        label={t("reverseEtl.create.workspaceChecking")}
                      />
                    )}
                  </Option>
                );
              })}
            </Dropdown>
            {iconButton(
              <ArrowClockwiseRegular />,
              t("reverseEtl.create.refreshWorkspaces"),
              () => void checkWorkspaces(),
              workspaceLookup.loading,
            )}
          </div>
        )}
      </Field>
      {workspaceLookup.loading && loading(t("reverseEtl.create.workspaceLoading"))}
      {lookupError(workspaceLookup.error, checkWorkspaces)}
      {workspace && (
        <>
          <Field label={fieldLabel(t("reverseEtl.create.item"))}>
            {(fieldProps) => (
              <div className={styles.pickerRow}>
                <Dropdown
                  {...fieldProps}
                  className={styles.picker}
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
                {iconButton(
                  <ArrowClockwiseRegular />,
                  t("reverseEtl.create.refreshItems"),
                  () => void loadItems(workspace),
                  items.loading,
                )}
              </div>
            )}
          </Field>
          {items.loading && loading(t("reverseEtl.create.itemLoading"))}
          {lookupError(items.error, (authorize) => loadItems(workspace, authorize))}
        </>
      )}
      {workspace && item && (
        <>
          <Field label={fieldLabel(t("reverseEtl.create.table"))}>
            {(fieldProps) => (
              <div className={styles.pickerRow}>
                <Dropdown
                  {...fieldProps}
                  className={styles.picker}
                  inlinePopup
                  disabled={!tables.value?.length}
                  value={table ? tableName(table) : ""}
                  selectedOptions={table ? [tableName(table)] : []}
                  onOptionSelect={(_, data) => {
                    const next = tables.value?.find((row) => tableName(row) === data.optionValue);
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
                  {tables.value?.map((row) => (
                    <Option key={tableName(row)} value={tableName(row)}>
                      {tableName(row)}
                    </Option>
                  ))}
                </Dropdown>
                {iconButton(
                  <ArrowClockwiseRegular />,
                  t("reverseEtl.create.refreshTables"),
                  () => void loadTables(workspace, item),
                  tables.loading,
                )}
              </div>
            )}
          </Field>
          {tables.loading && loading(t("reverseEtl.create.tableLoading"))}
          {lookupError(tables.error, (authorize) => loadTables(workspace, item, authorize))}
        </>
      )}
      {duplicateMessage}
    </>
  );
  const renderJob = () => (
    <>
      <Field label={fieldLabel(t("reverseEtl.create.jobName"))} validationMessage={nameValidationMessage}>
        <Input maxLength={256} value={displayName} onChange={(_, data) => setDisplayName(data.value)} />
      </Field>
      <label className={styles.runAfterCreation}>
        <Body1>{t("reverseEtl.create.runAfterCreation")}</Body1>
        <Switch checked={runAfterCreation} onChange={(_, data) => setRunAfterCreation(data.checked)} />
      </label>
    </>
  );
  const renderReview = () => (
    <>
      {connections.loading && loading(t("reverseEtl.create.checkingConnections"))}
      {busy && loading(t("reverseEtl.create.checkingDuplicates"))}
      {lookupError(connections.error, checkConnections)}
      {duplicateMessage}
      {error !== undefined && creationError(error)}
      {workspace &&
        item &&
        table &&
        reviewCard(
          <DocumentTableRegular />,
          t("reverseEtl.copyJobs.source"),
          renderDetails([
            [
              t("reverseEtl.copyJobs.workspace"),
              externalLink(fabricLinks.workspace(workspace.id), workspace.displayName),
            ],
            [
              t("reverseEtl.create.item"),
              externalLink(fabricLinks.item(workspace.id, item.id, item.type), item.displayName),
            ],
            [
              t("reverseEtl.create.table"),
              externalLink(fabricLinks.item(workspace.id, item.id, item.type), tableName(table)),
            ],
          ]),
          iconButton(<EditRegular />, t("reverseEtl.create.editSource"), () => moveTo(0), busy),
        )}
      {reviewCard(
        <DatabaseRegular />,
        t("reverseEtl.create.destination"),
        renderDetails([
          [t("reverseEtl.create.account"), accountName],
          [t("reverseEtl.create.database"), target.databaseId],
          [t("reverseEtl.create.container"), target.containerId],
        ]),
      )}
      {reviewCard(
        <SettingsRegular />,
        t("reverseEtl.create.stepJob"),
        renderDetails([
          [t("reverseEtl.create.jobName"), displayName],
          [
            t("reverseEtl.create.afterCreation"),
            runAfterCreation ? t("reverseEtl.create.runs") : t("reverseEtl.create.doesNotRun"),
          ],
        ]),
        iconButton(<EditRegular />, t("reverseEtl.create.editJob"), () => moveTo(1), busy),
      )}
      {connections.value &&
        reviewCard(
          <WrenchRegular />,
          t("reverseEtl.create.changes"),
          <div className={styles.stack}>
            {changes.map(({ icon, text }) => (
              <div key={text} className={styles.change}>
                {icon}
                <Body1>{text}</Body1>
              </div>
            ))}
          </div>,
        )}
    </>
  );
  const statusIcon = (state: OperationStatus["state"]) => {
    switch (state) {
      case "running":
        return <Spinner className={styles.progressSpinner} size="extra-tiny" aria-label={t(statusLabels.running)} />;
      case "done":
      case "alreadyDone":
        return <CheckmarkCircleFilled aria-hidden className={styles.done} />;
      case "failed":
        return <ErrorCircleFilled aria-hidden className={styles.error} />;
      case "pending":
      case "skipped":
        return <CircleRegular aria-hidden />;
    }
  };
  const renderProgress = () => (
    <>
      <Table size="small" aria-live="polite">
        <TableHeader>
          <TableRow>
            <TableHeaderCell>{t("reverseEtl.create.stepColumn")}</TableHeaderCell>
            <TableHeaderCell>{t("reverseEtl.create.statusColumn")}</TableHeaderCell>
          </TableRow>
        </TableHeader>
        <TableBody>
          {operations.map(([id, label]) => {
            const status = statuses[id];
            const state = status?.state ?? "pending";
            return (
              <TableRow key={id}>
                <TableCell>
                  <TableCellLayout media={statusIcon(state)}>{t(label)}</TableCellLayout>
                </TableCell>
                <TableCell>
                  {state === "failed" ? (
                    <div className={styles.failure}>
                      <Body1Strong className={styles.error}>{t(statusLabels.failed)}</Body1Strong>
                      <Body1 className={styles.error}>{errorText(status?.error)}</Body1>
                      {authorizeAction(status?.error)}
                    </div>
                  ) : (
                    <Body1>{t(statusLabels[state])}</Body1>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {error !== undefined && !operations.some(([id]) => statuses[id]?.error === error) && creationError(error)}
    </>
  );
  const steps: {
    key: CopyJobDraftV1["step"];
    label: string;
    description: React.ReactNode;
    content: () => JSX.Element;
    canContinue: boolean;
  }[] = [
    {
      key: "source",
      label: t("reverseEtl.create.stepSource"),
      description: (
        <>
          {t("reverseEtl.create.sourceDescription")}{" "}
          <Link href={LEARN_MORE_URL} target="_blank" rel="noopener noreferrer">
            {t("common.learnMore")} <OpenRegular aria-hidden />
          </Link>
        </>
      ),
      content: renderSource,
      canContinue: !!source && !!eligibility && !eligibility.reason && eligibility.error === undefined && !duplicate,
    },
    {
      key: "job",
      label: t("reverseEtl.create.stepDefineJob"),
      description: t("reverseEtl.create.jobDescription"),
      content: renderJob,
      canContinue: !nameValidationMessage,
    },
    {
      key: "review",
      label: t("reverseEtl.create.stepReview"),
      description: t("reverseEtl.create.reviewDescription"),
      content: renderReview,
      canContinue: !!connections.value && !duplicate,
    },
    {
      key: "progress",
      label: t("common.create"),
      description: t("reverseEtl.create.progressDescription"),
      content: renderProgress,
      canContinue: false,
    },
  ];
  const current = steps[stepIndex];
  const reviewing = current.key === "review";
  const progress = current.key === "progress";
  const createLabel = runAfterCreation ? t("reverseEtl.create.createAndRun") : t("common.create");
  const completed = (index: number) => index < stepIndex || (success && index === steps.length - 1);
  const navigable = (index: number) => index < stepIndex && !progress && !busy && !resumeStage;
  useEffect(() => {
    if (resumeStage === "create" && !resumedCreate.current) {
      resumedCreate.current = true;
      setResumeStage(undefined);
      void create();
    }
  }, [resumeStage]);
  return (
    <CosmosFluentProvider className="panelFormWrapper">
      <div className={mergeClasses("panelMainContent", styles.content)}>
        {resumeMessage && (
          <MessageBar intent="warning">
            <MessageBarBody>{resumeMessage}</MessageBarBody>
          </MessageBar>
        )}
        <Breadcrumb aria-label={t("reverseEtl.create.stepsLabel")}>
          {steps.map((step, index) => (
            <React.Fragment key={step.key}>
              <BreadcrumbItem>
                <BreadcrumbButton
                  current={index === stepIndex}
                  aria-current={index === stepIndex ? "step" : undefined}
                  disabledFocusable={index !== stepIndex && !navigable(index)}
                  icon={
                    completed(index) ? (
                      <CheckmarkCircleFilled aria-hidden className={styles.done} />
                    ) : (
                      <CircleHintFilled aria-hidden />
                    )
                  }
                  onClick={navigable(index) ? () => moveTo(index) : undefined}
                >
                  {step.label}
                </BreadcrumbButton>
              </BreadcrumbItem>
              {index < steps.length - 1 && <BreadcrumbDivider />}
            </React.Fragment>
          ))}
        </Breadcrumb>
        <div className={styles.stack}>
          <Caption1 block className={styles.description}>
            {current.description}
          </Caption1>
          {current.content()}
        </div>
      </div>
      <Toolbar className={mergeClasses("panelFooter", styles.footer)}>
        <ToolbarGroup>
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
          {(!progress || busy) && (
            <Button
              className={styles.previousAction}
              disabled={!stepIndex || busy}
              onClick={() => moveTo(stepIndex - 1)}
            >
              {t("common.previous")}
            </Button>
          )}
        </ToolbarGroup>
        <ToolbarGroup>
          {!progress || busy ? (
            <Button disabled={busy} onClick={() => onFinished({ viewJob: false })}>
              {t("common.cancel")}
            </Button>
          ) : (
            <Button onClick={() => onFinished({ copyJobId, viewJob: false })}>{t("common.close")}</Button>
          )}
        </ToolbarGroup>
      </Toolbar>
    </CosmosFluentProvider>
  );
};
