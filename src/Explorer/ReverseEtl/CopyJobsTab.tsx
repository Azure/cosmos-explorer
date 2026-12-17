import {
  Body1Strong,
  Button,
  Caption1,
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
  latest?: JobInstance | null;
}

const useStyles = makeStyles({
  manageConnections: {
    display: "flex",
    justifyContent: "flex-end",
    marginBottom: tokens.spacingVerticalM,
  },
  externalLink: {
    alignItems: "center",
    display: "inline-flex",
    gap: tokens.spacingHorizontalXS,
  },
  unfinishedMessage: {
    marginBottom: tokens.spacingVerticalL,
    marginTop: tokens.spacingVerticalL,
  },
  jobsTable: {
    minWidth: "800px",
    width: "100%",
  },
  tableCell: {
    hyphens: "auto",
    overflowWrap: "anywhere",
    whiteSpace: "normal",
  },
  tableHeaderCell: {
    whiteSpace: "nowrap",
  },
  sourceCell: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalXS,
  },
  sourceLine: {
    alignItems: "baseline",
    display: "grid",
    gap: tokens.spacingHorizontalXS,
    gridTemplateColumns: "max-content minmax(0, 1fr)",
  },
  sourceLabel: {
    fontWeight: tokens.fontWeightSemibold,
  },
  lastRunCell: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalXXS,
  },
  lastRunTime: {
    color: tokens.colorNeutralForeground2,
  },
  lastRunTableCell: {
    minWidth: "280px",
    whiteSpace: "nowrap",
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
  onCommandBarButtonsChange?: (buttons: CommandButtonComponentProps[]) => void;
}

const refreshButtonId = "reverseEtlRefreshButton";
const learnMoreUrl = "https://learn.microsoft.com/fabric/data-factory/what-is-copy-job";

const lastRunDisplay = (latest: ListedJob["latest"]): { status: string; time?: string } => {
  if (!latest) {
    return { status: latest === null ? t("reverseEtl.copyJobs.neverRun") : "" };
  }
  const start = latest.startTimeUtc ? new Date(latest.startTimeUtc).toLocaleString() : "";
  return {
    status: latest.status,
    time: latest.endTimeUtc
      ? t("reverseEtl.copyJobs.lastRunTime", {
          start,
          end: new Date(latest.endTimeUtc).toLocaleString(),
        })
      : t("reverseEtl.copyJobs.lastRunStartedAt", { start }),
  };
};

export const CopyJobsTab: React.FC<CopyJobsTabProps> = ({ databaseId, containerId, onCommandBarButtonsChange }) => {
  const styles = useStyles();
  const controller = useRef<AbortController>();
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
  const [draft, setDraft] = useState<CopyJobDraftV1>();
  const [promptOpen, setPromptOpen] = useState(false);
  const [autoOpen, setAutoOpen] = useState<{ draft?: CopyJobDraftV1 }>();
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

  const updateRow = useCallback((row: CopyJobRow, change: Partial<Pick<ListedJob, "latest" | "busy">>) => {
    setJobs((current) => current.map((job) => (job.row === row ? { ...job, ...change } : job)));
  }, []);

  const showError = useCallback((err: unknown) => {
    reportError(t("reverseEtl.copyJobs.tabTitle"), err);
    setError(err);
  }, []);

  const readLatest = useCallback(
    async (token: string, row: CopyJobRow, signal: AbortSignal) => {
      try {
        const [latest] = await listJobInstances(token, row.workspace.id, row.job.id, signal);
        if (!signal.aborted) {
          updateRow(row, { latest: latest ?? null, busy: false });
        }
      } catch (err) {
        if (!signal.aborted) {
          updateRow(row, { busy: false });
          showError(err);
        }
      }
    },
    [showError, updateRow],
  );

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
            if (!found && !failed) {
              setAutoOpen({ draft: currentDraft });
            }
          }
        }
      }
    },
    [getTarget, readLatest, showError],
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
    updateRow(row, { busy: true });
    try {
      const token = await acquireToken("fabric");
      if (cancelId) {
        await cancelJobInstance(token, row.workspace.id, row.job.id, cancelId, signal);
      } else {
        await runCopyJob(token, row.workspace.id, row.job.id, signal);
      }
      if (!signal.aborted) {
        await readLatest(token, row, signal);
      }
    } catch (err) {
      if (!signal.aborted) {
        updateRow(row, { busy: false });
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
  const columns = [
    { label: t("reverseEtl.copyJobs.name") },
    { label: t("reverseEtl.copyJobs.sourceInFabric") },
    { label: t("reverseEtl.copyJobs.connection") },
    { className: styles.lastRunTableCell, label: t("reverseEtl.copyJobs.lastRun") },
    { className: styles.actionColumn, label: actionsLabel },
  ];

  const renderTable = (entries: ListedJob[], showScan: boolean) => (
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
        {entries.map(({ row, latest, busy }) => {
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
              aria-selected={selectedId === job.id}
              appearance={selectedId === job.id ? "brand" : "none"}
            >
              {renderLinkCell(href, job.displayName)}
              <TableCell className={mergeClasses(styles.tableCell, styles.lastRunTableCell)}>
                <div className={styles.sourceCell}>
                  <div className={styles.sourceLine}>
                    <span className={styles.sourceLabel}>{t("reverseEtl.copyJobs.workspace")}:</span>
                    {renderLink(fabricLinks.workspace(workspace.id), workspace.displayName)}
                  </div>
                  <div className={styles.sourceLine}>
                    <span className={styles.sourceLabel}>{t("reverseEtl.copyJobs.oneLakeArtifact")}:</span>
                    {itemHref ? renderLink(itemHref, sourceItem?.displayName ?? itemId ?? "") : itemId}
                  </div>
                  <div className={styles.sourceLine}>
                    <span className={styles.sourceLabel}>{t("reverseEtl.create.table")}:</span>
                    {itemHref ? renderLink(itemHref, table) : table}
                  </div>
                </div>
              </TableCell>
              {renderLinkCell(connection && fabricLinks.connections(), connection?.displayName ?? "")}
              <TableCell className={styles.tableCell}>
                <div className={styles.lastRunCell}>
                  <Body1Strong>{lastRun.status}</Body1Strong>
                  {lastRun.time && <Caption1 className={styles.lastRunTime}>{lastRun.time}</Caption1>}
                </div>
              </TableCell>
              <TableCell className={styles.actionColumn}>
                <Menu>
                  <MenuTrigger disableButtonEnhancement>
                    <Button appearance="subtle" icon={<MoreHorizontalRegular />} aria-label={actionsLabel} />
                  </MenuTrigger>
                  <MenuPopover>
                    <MenuList>
                      <MenuItem disabled={busy} onClick={() => runOrCancel(row)}>
                        {t("reverseEtl.copyJobs.runNow")}
                      </MenuItem>
                      <MenuItem
                        disabled={busy || (latest?.status !== "NotStarted" && latest?.status !== "InProgress")}
                        onClick={() => latest && runOrCancel(row, latest.id)}
                      >
                        {t("reverseEtl.copyJobs.cancelRun")}
                      </MenuItem>
                      <MenuItemLink
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        secondaryContent={<OpenRegular aria-hidden />}
                      >
                        {t("reverseEtl.copyJobs.openInFabric")}
                      </MenuItemLink>
                      <MenuItem onClick={() => setDeleteRow(row)}>{t("common.delete")}</MenuItem>
                    </MenuList>
                  </MenuPopover>
                </Menu>
              </TableCell>
            </TableRow>
          );
        })}
        {showScan && (
          <TableRow>
            <TableCell colSpan={columns.length}>
              <Spinner
                size="tiny"
                labelPosition="after"
                label={
                  progress ? t("reverseEtl.copyJobs.progress", progress) : t("reverseEtl.copyJobs.progressStarting")
                }
              />
            </TableCell>
          </TableRow>
        )}
      </TableBody>
    </Table>
  );

  const unconfirmed = jobs.filter((job) => job.unconfirmed);
  const confirmed = jobs.filter((job) => !job.unconfirmed);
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
      <div className={styles.manageConnections}>
        <Link
          className={styles.externalLink}
          href={fabricLinks.connections()}
          target="_blank"
          rel="noopener noreferrer"
        >
          {t("reverseEtl.copyJobs.manageConnections")}
          <OpenRegular aria-hidden />
        </Link>
      </div>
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
          {error instanceof FabricAuthenticationRequiredError && (
            <MessageBarActions>
              <Button size="small" onClick={() => scan(true)}>
                {t("reverseEtl.checks.authorize")}
              </Button>
            </MessageBarActions>
          )}
        </MessageBar>
      )}
      {(scanning || confirmed.length > 0) && renderTable(confirmed, scanning)}
      {unconfirmed.length > 0 && (
        <>
          <h3>{t("reverseEtl.copyJobs.unconfirmedTitle")}</h3>
          <p>{t("reverseEtl.copyJobs.unconfirmedHint")}</p>
          {renderTable(unconfirmed, false)}
        </>
      )}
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
