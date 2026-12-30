import {
  Body1Strong,
  Button,
  Card,
  Dialog,
  DialogActions,
  DialogBody,
  DialogSurface,
  DialogTitle,
  Link,
  Menu,
  MenuItem,
  MenuItemLink,
  MenuList,
  MenuPopover,
  MenuTrigger,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  MessageBarTitle,
  makeStyles,
  mergeClasses,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableCellLayout,
  TableHeader,
  TableHeaderCell,
  TableRow,
  tokens,
} from "@fluentui/react-components";
import { MoreHorizontalRegular, OpenRegular } from "@fluentui/react-icons";
import Fabric48Color from "@fabric-msft/svg-icons/Fabric48Color";
import { stringifyError } from "Common/stringifyError";
import { CommandButtonComponentProps } from "Explorer/Controls/CommandButton/CommandButtonComponent";
import { CreateCopyJobPanel } from "Explorer/ReverseEtl/CreateCopyJobPanel";
import { DeleteCopyJobDialog } from "Explorer/ReverseEtl/DeleteCopyJobDialog";
import { CopyJobDraftV1, discardDraft, loadDraft } from "Explorer/ReverseEtl/copyJobDraft";
import { CopyJobRow, scanCopyJobs } from "Explorer/ReverseEtl/copyJobScan";
import { reportError } from "Explorer/ReverseEtl/reportError";
import { CosmosFluentProvider } from "Explorer/Theme/ThemeUtil";
import { t } from "Localization/t";
import { userContext } from "UserContext";
import { FabricAuthenticationRequiredError, acquireToken, fabricLinks } from "Utils/FabricWorkspaces";
import { JobInstance, cancelJobInstance, listJobInstances, runCopyJob } from "Utils/ReverseEtlApi";
import { useSidePanel } from "hooks/useSidePanel";
import React, { useCallback, useEffect, useRef, useState } from "react";
import AddIcon from "../../../images/Add.svg";
import RefreshIcon from "../../../images/refresh-cosmos.svg";

interface ListedJob {
  row: CopyJobRow;
  unconfirmed: boolean;
  busy: boolean;
  polling?: boolean;
  latest?: JobInstance | null;
}

interface PendingRunRetry {
  row: CopyJobRow;
  previousLatest: JobInstance | null;
}

const useStyles = makeStyles({
  unfinishedMessage: {
    marginBottom: tokens.spacingVerticalL,
    marginTop: tokens.spacingVerticalL,
  },
  jobsTable: {
    minWidth: "800px",
    width: "100%",
  },
  jobRow: {
    "& > td": {
      paddingTop: tokens.spacingVerticalL,
      paddingBottom: tokens.spacingVerticalL,
    },
  },
  manageConnections: {
    display: "flex",
    justifyContent: "flex-end",
    marginTop: tokens.spacingVerticalM,
  },
  externalLink: {
    alignItems: "center",
    display: "inline-flex",
    gap: tokens.spacingHorizontalXS,
  },
  tableCell: {
    hyphens: "auto",
    overflowWrap: "anywhere",
    whiteSpace: "normal",
  },
  tableHeaderCell: {
    whiteSpace: "nowrap",
  },
  detailsCell: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalXS,
  },
  detailsLine: {
    alignItems: "baseline",
    display: "grid",
    gap: tokens.spacingHorizontalXS,
    gridTemplateColumns: "max-content minmax(0, 1fr)",
  },
  detailsLabel: {
    fontWeight: tokens.fontWeightSemibold,
  },
  lastRunTableCell: {
    minWidth: "280px",
    whiteSpace: "nowrap",
  },
  compactSpinner: {
    gap: tokens.spacingHorizontalS,
  },
  spinnerLabel: {
    padding: 0,
  },
  actionColumn: {
    maxWidth: "48px",
    minWidth: "48px",
    textAlign: "center",
    width: "48px",
  },
  emptyState: {
    alignItems: "center",
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalL,
    maxWidth: "520px",
    padding: `${tokens.spacingVerticalXXL} ${tokens.spacingHorizontalXXL}`,
    textAlign: "center",
  },
  emptyStateContainer: {
    alignItems: "center",
    display: "flex",
    justifyContent: "center",
    minHeight: "360px",
    padding: tokens.spacingVerticalXXL,
  },
  emptyStateIcon: {
    height: "64px",
    width: "64px",
  },
  emptyStateTitle: {
    display: "block",
    maxWidth: "420px",
    textAlign: "center",
    width: "100%",
  },
  emptyStateActions: {
    alignItems: "center",
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
  },
});

interface CopyJobsTabProps {
  databaseId: string;
  containerId: string;
  autoOpenDraft?: boolean;
  openNewJobOnMount?: boolean;
  onCommandBarButtonsChange?: (buttons: CommandButtonComponentProps[]) => void;
}

const refreshButtonId = "reverseEtlRefreshButton";
const learnMoreUrl = "https://learn.microsoft.com/fabric/data-factory/what-is-copy-job";
const runPollIntervalMs = 1000;
const runPollAttempts = 60;
const inProgressPollIntervalMs = 30000;
const queuedRun: JobInstance = { id: "", status: "Queued" };

const waitForPoll = (signal: AbortSignal, intervalMs = runPollIntervalMs): Promise<void> =>
  new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timeout);
      resolve();
    };
    const timeout = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, intervalMs);
    signal.addEventListener("abort", onAbort, { once: true });
  });

const displayRunStatus = (status: string): string => {
  switch (status) {
    case "Queued":
      return t("reverseEtl.copyJobs.statusQueued");
    case "NotStarted":
      return t("reverseEtl.copyJobs.statusNotStarted");
    case "InProgress":
      return t("reverseEtl.copyJobs.statusInProgress");
    case "Completed":
      return t("reverseEtl.copyJobs.statusCompleted");
    case "Failed":
      return t("reverseEtl.copyJobs.statusFailed");
    case "Canceled":
    case "Cancelled":
      return t("reverseEtl.copyJobs.statusCancelled");
    default:
      return status;
  }
};

const displayCredentialType = (credentialType: string): string => {
  switch (credentialType) {
    case "WorkspaceIdentity":
      return t("reverseEtl.copyJobs.credentialWorkspaceIdentity");
    case "OAuth2":
      return t("reverseEtl.copyJobs.credentialOAuth2");
    case "Key":
      return t("reverseEtl.copyJobs.credentialKey");
    case "ServicePrincipal":
      return t("reverseEtl.copyJobs.credentialServicePrincipal");
    default:
      return credentialType;
  }
};

const displayConnectionRole = (role: string): string => {
  switch (role) {
    case "Owner":
      return t("reverseEtl.copyJobs.roleOwner");
    case "User":
      return t("reverseEtl.copyJobs.roleUser");
    case "UserWithReshare":
      return t("reverseEtl.copyJobs.roleUserWithReshare");
    default:
      return role;
  }
};

const lastRunDisplay = (
  latest: ListedJob["latest"],
): { status: string; start?: string; end?: string; duration?: string } => {
  if (!latest) {
    return { status: latest === null ? t("reverseEtl.copyJobs.neverRun") : "" };
  }
  const start = latest.startTimeUtc ? new Date(latest.startTimeUtc) : undefined;
  const end = latest.endTimeUtc ? new Date(latest.endTimeUtc) : undefined;
  if (!start || !Number.isFinite(start.getTime())) {
    return { status: displayRunStatus(latest.status) };
  }
  if (!end || !Number.isFinite(end.getTime()) || end < start) {
    return { status: displayRunStatus(latest.status), start: start.toLocaleString() };
  }
  const totalSeconds = Math.floor((end.getTime() - start.getTime()) / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const seconds = totalSeconds % 60;
  const duration = hours
    ? t("reverseEtl.copyJobs.durationHours", { hours, minutes, seconds })
    : minutes
    ? t("reverseEtl.copyJobs.durationMinutes", { minutes, seconds })
    : t("reverseEtl.copyJobs.durationSeconds", { seconds });
  return {
    status: displayRunStatus(latest.status),
    start: start.toLocaleString(),
    end: end.toLocaleString(),
    duration,
  };
};

export const CopyJobsTab: React.FC<CopyJobsTabProps> = ({
  databaseId,
  containerId,
  autoOpenDraft = true,
  openNewJobOnMount = false,
  onCommandBarButtonsChange,
}) => {
  const styles = useStyles();
  const controller = useRef<AbortController>();
  const jobsRef = useRef<ListedJob[]>([]);
  const lastInProgressPoll = useRef(new Map<CopyJobRow, number>());
  const firstScan = useRef(true);
  const copyJobPaneOpen = useRef(false);
  const paneReachedCreate = useRef(false);
  const [jobs, setJobs] = useState<ListedJob[]>([]);
  const [deleteRow, setDeleteRow] = useState<CopyJobRow>();
  const [selectedId, setSelectedId] = useState<string>();
  const [scanning, setScanning] = useState(true);
  const [progress, setProgress] = useState<{ scanned: number; total: number }>();
  const [unreadable, setUnreadable] = useState(0);
  const [workspacesFailed, setWorkspacesFailed] = useState(0);
  const [error, setError] = useState<unknown>();
  const [pendingRunRetry, setPendingRunRetry] = useState<PendingRunRetry>();
  const [draft, setDraft] = useState<CopyJobDraftV1>();
  const [promptOpen, setPromptOpen] = useState(false);
  const [autoOpen, setAutoOpen] = useState<{ draft?: CopyJobDraftV1 } | undefined>(openNewJobOnMount ? {} : undefined);
  const actionsLabel = t("containerCopy.monitorJobs.columns.actions");
  const getTarget = useCallback(
    () => ({
      accountId: userContext.databaseAccount?.id ?? "",
      documentEndpoint: userContext.databaseAccount?.properties?.documentEndpoint ?? "",
      databaseId,
      containerId,
    }),
    [databaseId, containerId],
  );

  const updateRow = useCallback((row: CopyJobRow, change: Partial<Pick<ListedJob, "latest" | "busy" | "polling">>) => {
    setJobs((current) => current.map((job) => (job.row === row ? { ...job, ...change } : job)));
  }, []);

  const showError = useCallback((err: unknown) => {
    reportError(t("reverseEtl.copyJobs.tabTitle"), err);
    setError(err);
  }, []);

  const readLatest = useCallback(
    async (
      token: string,
      row: CopyJobRow,
      signal: AbortSignal,
      pendingRun?: { previousLatest: JobInstance | null },
    ) => {
      try {
        let latest: JobInstance | undefined;
        for (let attempt = 0; attempt < runPollAttempts && !signal.aborted; attempt++) {
          [latest] = await listJobInstances(token, row.workspace.id, row.job.id, signal);
          if (!pendingRun || (latest !== undefined && latest.id !== pendingRun.previousLatest?.id)) {
            break;
          }
          if (attempt === runPollAttempts - 1) {
            setPendingRunRetry({ row, previousLatest: pendingRun.previousLatest });
            throw new Error(t("reverseEtl.copyJobs.runStatusTimeout"));
          }
          await waitForPoll(signal);
        }
        if (!signal.aborted) {
          updateRow(row, { latest: latest ?? null, busy: false, polling: false });
          setPendingRunRetry(undefined);
        }
      } catch (err) {
        if (!signal.aborted) {
          updateRow(row, {
            ...(pendingRun ? { latest: pendingRun.previousLatest } : {}),
            busy: false,
            polling: false,
          });
          showError(err);
        }
      }
    },
    [showError, updateRow],
  );

  useEffect(() => {
    const pollingController = new AbortController();
    let requestInFlight = false;
    const interval = setInterval(() => {
      if (requestInFlight) {
        return;
      }
      const now = Date.now();
      const rowsToPoll = jobsRef.current.filter(({ row, latest, polling }) => {
        if (polling || latest?.status === "Queued" || latest?.status === "NotStarted") {
          return !polling;
        }
        if (latest?.status !== "InProgress") {
          lastInProgressPoll.current.delete(row);
          return false;
        }
        const lastPoll = lastInProgressPoll.current.get(row) ?? now;
        if (now - lastPoll < inProgressPollIntervalMs) {
          lastInProgressPoll.current.set(row, lastPoll);
          return false;
        }
        lastInProgressPoll.current.set(row, now);
        return true;
      });
      if (rowsToPoll.length === 0) {
        return;
      }
      requestInFlight = true;
      void (async () => {
        try {
          const token = await acquireToken("fabric");
          const results = await Promise.all(
            rowsToPoll.map(async ({ row }) => {
              try {
                const [latest] = await listJobInstances(token, row.workspace.id, row.job.id, pollingController.signal);
                return { row, latest: latest ?? null };
              } catch (err) {
                if (!pollingController.signal.aborted) {
                  showError(err);
                }
                return undefined;
              }
            }),
          );
          if (!pollingController.signal.aborted) {
            const latestByRow = new Map(
              results
                .filter((result): result is NonNullable<typeof result> => result !== undefined)
                .map((result) => [result.row, result.latest]),
            );
            setJobs((current) =>
              current.map((job) => (latestByRow.has(job.row) ? { ...job, latest: latestByRow.get(job.row) } : job)),
            );
          }
        } catch (err) {
          if (!pollingController.signal.aborted) {
            showError(err);
          }
        } finally {
          requestInFlight = false;
        }
      })();
    }, runPollIntervalMs);

    return () => {
      clearInterval(interval);
      pollingController.abort();
    };
  }, [showError]);

  useEffect(() => {
    jobsRef.current = jobs;
    const activeRows = new Set(jobs.filter(({ latest }) => latest?.status === "InProgress").map(({ row }) => row));
    const now = Date.now();
    activeRows.forEach((row) => {
      if (!lastInProgressPoll.current.has(row)) {
        lastInProgressPoll.current.set(row, now);
      }
    });
    lastInProgressPoll.current.forEach((_, row) => {
      if (!activeRows.has(row)) {
        lastInProgressPoll.current.delete(row);
      }
    });
  }, [jobs]);

  const scan = useCallback(
    async (authorize = false) => {
      controller.current?.abort();
      controller.current = new AbortController();
      const { signal } = controller.current;
      const loaded = loadDraft(getTarget());
      const currentDraft = loaded?.source ? loaded : undefined;
      setDraft(currentDraft);
      let found = false;
      let failed = false;
      setJobs([]);
      setProgress(undefined);
      setUnreadable(0);
      setWorkspacesFailed(0);
      setError(undefined);
      setPendingRunRetry(undefined);
      setScanning(true);
      try {
        const token = authorize ? await acquireToken("fabric", true) : await acquireToken("fabric");
        if (signal.aborted) {
          return;
        }
        await scanCopyJobs(
          token,
          getTarget(),
          (event) => {
            if (signal.aborted) {
              return;
            }
            switch (event.kind) {
              case "match":
              case "unconfirmed":
                found = true;
                setJobs((current) => [
                  ...current,
                  { row: event.row, unconfirmed: event.kind === "unconfirmed", busy: true },
                ]);
                void readLatest(token, event.row, signal);
                break;
              case "progress":
                setProgress({ scanned: event.scanned, total: event.total });
                break;
              case "unreadable":
                setUnreadable((count) => count + 1);
                break;
              case "workspaceFailed":
                reportError(`${t("reverseEtl.copyJobs.tabTitle")}: ${event.workspace.displayName}`, event.error);
                setWorkspacesFailed((count) => count + 1);
                break;
            }
          },
          signal,
        );
      } catch (err) {
        if (!signal.aborted) {
          failed = true;
          showError(err);
        }
      } finally {
        if (!signal.aborted) {
          setScanning(false);
          if (firstScan.current) {
            firstScan.current = false;
            if (!found && !failed && autoOpenDraft && !openNewJobOnMount) {
              setAutoOpen({ draft: currentDraft });
            }
          }
        }
      }
    },
    [autoOpenDraft, getTarget, openNewJobOnMount, readLatest, showError],
  );

  useEffect(() => {
    void scan();
    return () => controller.current?.abort();
  }, [scan]);

  useEffect(
    () =>
      useSidePanel.subscribe((state, previous) => {
        if (previous.isOpen && !state.isOpen && copyJobPaneOpen.current) {
          copyJobPaneOpen.current = false;
          const loaded = loadDraft(getTarget());
          setDraft(loaded?.source ? loaded : undefined);
          if (paneReachedCreate.current || loaded?.copyJobId || loaded?.step === "progress") {
            void scan();
          }
        }
      }),
    [getTarget, scan],
  );

  const openPanel = useCallback(
    (resumeDraft?: CopyJobDraftV1) => {
      copyJobPaneOpen.current = true;
      paneReachedCreate.current = false;
      useSidePanel.getState().openSidePanel(
        t("reverseEtl.copyJobs.newCopyJob"),
        <CreateCopyJobPanel
          target={getTarget()}
          accountName={userContext.databaseAccount?.name ?? ""}
          existingRows={jobs.filter((job) => !job.unconfirmed).map((job) => job.row)}
          draft={resumeDraft}
          onCreateStarted={() => {
            paneReachedCreate.current = true;
          }}
          onFinished={({ copyJobId, viewJob }) => {
            if (copyJobId) {
              if (viewJob) {
                setSelectedId(copyJobId);
              }
              paneReachedCreate.current = true;
            }
            useSidePanel.getState().closeSidePanel();
          }}
        />,
        "600px",
      );
    },
    [getTarget, jobs],
  );
  const startCopyJob = useCallback(() => (draft ? setPromptOpen(true) : openPanel()), [draft, openPanel]);
  useEffect(() => {
    if (autoOpen) {
      setAutoOpen(undefined);
      if (!useSidePanel.getState().isOpen && !promptOpen) {
        openPanel(autoOpen.draft);
      }
    }
  }, [autoOpen, openPanel, promptOpen]);

  const refresh = useCallback(() => {
    setSelectedId(undefined);
    void scan();
  }, [scan]);

  useEffect(() => {
    onCommandBarButtonsChange?.([
      {
        iconSrc: AddIcon,
        iconAlt: t("reverseEtl.copyJobs.newCopyJob"),
        onCommandClick: startCopyJob,
        commandButtonLabel: t("reverseEtl.copyJobs.newCopyJob"),
        ariaLabel: t("reverseEtl.copyJobs.newCopyJob"),
        hasPopup: true,
      },
      {
        id: refreshButtonId,
        iconSrc: RefreshIcon,
        iconAlt: t("common.refresh"),
        onCommandClick: refresh,
        commandButtonLabel: t("common.refresh"),
        ariaLabel: t("common.refresh"),
        hasPopup: false,
      },
    ]);
    return () => onCommandBarButtonsChange?.([]);
  }, [onCommandBarButtonsChange, refresh, startCopyJob]);

  const runOrCancel = async (row: CopyJobRow, cancelId?: string) => {
    const signal = controller.current?.signal;
    if (!signal || signal.aborted) {
      return;
    }
    setError(undefined);
    setPendingRunRetry(undefined);
    const previousLatest = jobs.find((job) => job.row === row)?.latest ?? null;
    updateRow(row, { busy: true, polling: false });
    try {
      const token = await acquireToken("fabric");
      if (cancelId) {
        await cancelJobInstance(token, row.workspace.id, row.job.id, cancelId, signal);
      } else {
        await runCopyJob(token, row.workspace.id, row.job.id, signal);
        updateRow(row, { latest: queuedRun, busy: false, polling: true });
      }
      if (!signal.aborted) {
        await readLatest(token, row, signal, cancelId === undefined ? { previousLatest } : undefined);
      }
    } catch (err) {
      if (!signal.aborted) {
        updateRow(row, { busy: false, polling: false });
        showError(err);
      }
    }
  };

  const retryPendingRun = async () => {
    const signal = controller.current?.signal;
    if (!pendingRunRetry || !signal || signal.aborted) {
      return;
    }
    const { row, previousLatest } = pendingRunRetry;
    setError(undefined);
    setPendingRunRetry(undefined);
    updateRow(row, { latest: queuedRun, busy: false, polling: true });
    try {
      const token = await acquireToken("fabric");
      await readLatest(token, row, signal, { previousLatest });
    } catch (err) {
      if (!signal.aborted) {
        updateRow(row, { latest: previousLatest, busy: false, polling: false });
        showError(err);
      }
    }
  };

  const renderLink = (href: string, text: string) => (
    <Link href={href} target="_blank" rel="noopener noreferrer">
      {text}
    </Link>
  );
  const renderLinkCell = (href: string | undefined, text: string) => (
    <TableCell className={styles.tableCell}>
      <TableCellLayout>{href ? renderLink(href, text) : text}</TableCellLayout>
    </TableCell>
  );
  const renderDetail = (label: string, value: React.ReactNode) => (
    <div className={styles.detailsLine}>
      <span className={styles.detailsLabel}>{label}:</span>
      <span>{value}</span>
    </div>
  );
  const manageConnectionsLink = (
    <Link className={styles.externalLink} href={fabricLinks.connections()} target="_blank" rel="noopener noreferrer">
      {t("reverseEtl.copyJobs.manageConnections")}
      <OpenRegular aria-hidden />
    </Link>
  );
  const columns = [
    { label: t("reverseEtl.copyJobs.name") },
    { label: t("reverseEtl.copyJobs.sourceInFabric") },
    { label: t("reverseEtl.copyJobs.connection") },
    { className: styles.lastRunTableCell, label: t("reverseEtl.copyJobs.lastRun") },
    { className: styles.actionColumn, label: actionsLabel },
  ];

  const jobsTable = (
    <Table className={styles.jobsTable} size="small">
      <TableHeader>
        <TableRow>
          {columns.map((column) => (
            <TableHeaderCell className={mergeClasses(styles.tableHeaderCell, column.className)} key={column.label}>
              {column.label}
            </TableHeaderCell>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {jobs.map(({ row, latest, busy, unconfirmed }) => {
          const { workspace, job, sourceItem, summary, activity, connection } = row;
          const href = fabricLinks.copyJob(workspace.id, job.id);
          const itemId = sourceItem?.id ?? summary.sourceItemId;
          const itemHref =
            itemId &&
            fabricLinks.item(summary.sourceWorkspaceId ?? workspace.id, itemId, sourceItem?.type ?? summary.sourceType);
          const table = activity.schema ? `${activity.schema}.${activity.table}` : activity.table;
          const lastRun = lastRunDisplay(latest);
          return (
            <TableRow
              key={`${workspace.id}/${job.id}`}
              className={styles.jobRow}
              aria-selected={selectedId === job.id}
              appearance={selectedId === job.id ? "brand" : "none"}
            >
              {renderLinkCell(href, job.displayName)}
              <TableCell className={mergeClasses(styles.tableCell, styles.lastRunTableCell)}>
                <div className={styles.detailsCell}>
                  {renderDetail(
                    t("reverseEtl.copyJobs.workspace"),
                    renderLink(fabricLinks.workspace(workspace.id), workspace.displayName),
                  )}
                  {renderDetail(
                    t("reverseEtl.copyJobs.oneLakeArtifact"),
                    itemHref ? renderLink(itemHref, sourceItem?.displayName ?? itemId ?? "") : itemId,
                  )}
                  {renderDetail(t("reverseEtl.create.table"), itemHref ? renderLink(itemHref, table) : table)}
                </div>
              </TableCell>
              {unconfirmed ? (
                <TableCell className={styles.tableCell}>
                  <MessageBar intent="error" layout="multiline">
                    <MessageBarBody>
                      <MessageBarTitle>{t("reverseEtl.copyJobs.unconfirmedTitle")}</MessageBarTitle>
                      {t("reverseEtl.copyJobs.unconfirmedHint")} {manageConnectionsLink}
                    </MessageBarBody>
                  </MessageBar>
                </TableCell>
              ) : (
                <TableCell className={styles.tableCell}>
                  {connection && (
                    <div className={styles.detailsCell}>
                      {renderDetail(
                        t("reverseEtl.copyJobs.connectionName"),
                        renderLink(fabricLinks.connections(), connection.displayName),
                      )}
                      {connection.credentialType &&
                        renderDetail(
                          t("reverseEtl.copyJobs.authentication"),
                          displayCredentialType(connection.credentialType),
                        )}
                      {connection.myRole &&
                        renderDetail(t("reverseEtl.copyJobs.yourAccess"), displayConnectionRole(connection.myRole))}
                    </div>
                  )}
                </TableCell>
              )}
              <TableCell className={styles.tableCell}>
                <div className={styles.detailsCell}>
                  {lastRun.status && renderDetail(t("containerCopy.monitorJobs.columns.status"), lastRun.status)}
                  {lastRun.start && renderDetail(t("reverseEtl.copyJobs.lastRunStart"), lastRun.start)}
                  {lastRun.end && renderDetail(t("reverseEtl.copyJobs.lastRunEnd"), lastRun.end)}
                  {lastRun.duration && renderDetail(t("containerCopy.monitorJobs.columns.duration"), lastRun.duration)}
                </div>
              </TableCell>
              <TableCell className={styles.actionColumn}>
                <Menu>
                  <MenuTrigger disableButtonEnhancement>
                    <Button appearance="subtle" icon={<MoreHorizontalRegular />} aria-label={actionsLabel} />
                  </MenuTrigger>
                  <MenuPopover>
                    <MenuList>
                      {!unconfirmed && (
                        <MenuItem
                          disabled={
                            busy ||
                            latest?.status === "Queued" ||
                            latest?.status === "NotStarted" ||
                            latest?.status === "InProgress"
                          }
                          onClick={() => runOrCancel(row)}
                        >
                          {t("reverseEtl.copyJobs.runNow")}
                        </MenuItem>
                      )}
                      {!unconfirmed && (
                        <MenuItem
                          disabled={busy || (latest?.status !== "NotStarted" && latest?.status !== "InProgress")}
                          onClick={() => latest && runOrCancel(row, latest.id)}
                        >
                          {t("reverseEtl.copyJobs.cancelRun")}
                        </MenuItem>
                      )}
                      <MenuItemLink
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        secondaryContent={<OpenRegular aria-hidden />}
                      >
                        {t("reverseEtl.copyJobs.openInFabric")}
                      </MenuItemLink>
                      {!unconfirmed && <MenuItem onClick={() => setDeleteRow(row)}>{t("common.delete")}</MenuItem>}
                    </MenuList>
                  </MenuPopover>
                </Menu>
              </TableCell>
            </TableRow>
          );
        })}
        {scanning && (
          <TableRow>
            <TableCell colSpan={columns.length}>
              <Spinner
                className={styles.compactSpinner}
                size="tiny"
                labelPosition="after"
                label={{
                  children: progress
                    ? t("reverseEtl.copyJobs.progress", progress)
                    : t("reverseEtl.copyJobs.progressStarting"),
                  className: styles.spinnerLabel,
                }}
              />
            </TableCell>
          </TableRow>
        )}
      </TableBody>
    </Table>
  );

  return (
    <CosmosFluentProvider style={{ padding: 16, overflow: "auto", height: "100%" }}>
      {draft?.source && (
        <MessageBar className={styles.unfinishedMessage}>
          <MessageBarBody>
            {t("reverseEtl.resume.banner", {
              item: draft.source.itemName,
              table: draft.source.schema ? `${draft.source.schema}.${draft.source.table}` : draft.source.table,
              step: {
                source: t("reverseEtl.copyJobs.source"),
                job: t("reverseEtl.create.stepJob"),
                review: t("reverseEtl.create.stepReview"),
                progress: t("common.create"),
              }[draft.step],
            })}
          </MessageBarBody>
          <MessageBarActions>
            <Button size="small" onClick={() => openPanel(draft)}>
              {t("reverseEtl.resume.resume")}
            </Button>
            <Button
              size="small"
              onClick={() => {
                discardDraft(getTarget());
                setDraft(undefined);
              }}
            >
              {t("reverseEtl.resume.discard")}
            </Button>
          </MessageBarActions>
        </MessageBar>
      )}
      {deleteRow && (
        <DeleteCopyJobDialog
          row={deleteRow}
          target={getTarget()}
          onCancel={() => setDeleteRow(undefined)}
          onDeleted={(cleanupError) => {
            setJobs((current) => current.filter(({ row }) => row !== deleteRow));
            setDeleteRow(undefined);
            if (cleanupError === undefined) {
              setError(undefined);
            } else {
              showError(cleanupError);
            }
            document.getElementById(refreshButtonId)?.focus();
          }}
        />
      )}
      <Dialog open={promptOpen} onOpenChange={(_, data) => setPromptOpen(data.open)}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>{t("reverseEtl.resume.prompt")}</DialogTitle>
            <DialogActions>
              <Button
                appearance="primary"
                onClick={() => {
                  setPromptOpen(false);
                  openPanel(draft);
                }}
              >
                {t("reverseEtl.resume.resume")}
              </Button>
              <Button
                onClick={() => {
                  discardDraft(getTarget());
                  setDraft(undefined);
                  setPromptOpen(false);
                  openPanel();
                }}
              >
                {t("reverseEtl.resume.startOver")}
              </Button>
              <Button onClick={() => setPromptOpen(false)}>{t("common.cancel")}</Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
      {error !== undefined && error !== null && (
        <MessageBar intent="error">
          <MessageBarBody>{error instanceof Error ? error.message : stringifyError(error)}</MessageBarBody>
          {(error instanceof FabricAuthenticationRequiredError || pendingRunRetry) && (
            <MessageBarActions>
              {error instanceof FabricAuthenticationRequiredError && (
                <Button size="small" onClick={() => scan(true)}>
                  {t("reverseEtl.checks.authorize")}
                </Button>
              )}
              {pendingRunRetry && (
                <Button size="small" onClick={retryPendingRun}>
                  {t("common.tryAgain")}
                </Button>
              )}
            </MessageBarActions>
          )}
        </MessageBar>
      )}
      {(scanning || jobs.length > 0) && jobsTable}
      {!scanning && !error && !jobs.length && (
        <div className={styles.emptyStateContainer}>
          <Card className={styles.emptyState} appearance="outline">
            <Fabric48Color className={styles.emptyStateIcon} aria-hidden />
            <Body1Strong className={styles.emptyStateTitle} role="heading" aria-level={2}>
              {t("reverseEtl.copyJobs.empty")}
            </Body1Strong>
            <div className={styles.emptyStateActions}>
              <Link href={learnMoreUrl} target="_blank" rel="noopener noreferrer">
                {t("common.learnMore")}
              </Link>
              <Button appearance="primary" onClick={startCopyJob}>
                {t("reverseEtl.copyJobs.createCopyJob")}
              </Button>
            </div>
          </Card>
        </div>
      )}
      <div className={styles.manageConnections}>{manageConnectionsLink}</div>
      {unreadable > 0 && (
        <p>
          {t("reverseEtl.copyJobs.unreadable", { count: unreadable })}{" "}
          <Button size="small" onClick={() => scan()}>
            {t("common.retry")}
          </Button>
        </p>
      )}
      {workspacesFailed > 0 && (
        <p>
          {t("reverseEtl.copyJobs.workspacesFailed", { count: workspacesFailed })}{" "}
          <Button size="small" onClick={() => scan()}>
            {t("common.retry")}
          </Button>
        </p>
      )}
    </CosmosFluentProvider>
  );
};
