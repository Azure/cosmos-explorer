import {
  Button,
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
  MessageBarBody,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Toolbar,
} from "@fluentui/react-components";
import { MoreHorizontalRegular } from "@fluentui/react-icons";
import { stringifyError } from "Common/stringifyError";
import { ReverseEtlPanel } from "Explorer/Panes/ReverseEtlPanel";
import { CreateCopyJobPanel } from "Explorer/ReverseEtl/CreateCopyJobPanel";
import { DeleteCopyJobDialog } from "Explorer/ReverseEtl/DeleteCopyJobDialog";
import { CopyJobDraftV1, discardDraft, loadDraft } from "Explorer/ReverseEtl/copyJobDraft";
import { CopyJobRow, scanCopyJobs } from "Explorer/ReverseEtl/copyJobScan";
import { CosmosFluentProvider } from "Explorer/Theme/ThemeUtil";
import { t } from "Localization/t";
import { userContext } from "UserContext";
import {
  FabricAuthenticationRequiredError,
  acquireToken,
  getFabricEndpoints,
  isTestTokenAllowed,
} from "Utils/FabricWorkspaces";
import { JobInstance, cancelJobInstance, listJobInstances, runCopyJob } from "Utils/ReverseEtlApi";
import { useSidePanel } from "hooks/useSidePanel";
import React, { useCallback, useEffect, useRef, useState } from "react";

interface ListedJob {
  row: CopyJobRow;
  unconfirmed: boolean;
  busy: boolean;
  latest?: JobInstance | null;
}

const lastRunText = (latest: ListedJob["latest"]): string => {
  if (!latest) {
    return latest === null ? t("reverseEtl.copyJobs.neverRun") : "";
  }
  const start = latest.startTimeUtc ? new Date(latest.startTimeUtc).toLocaleString() : "";
  return latest.endTimeUtc
    ? t("reverseEtl.copyJobs.lastRunValue", {
        status: latest.status,
        start,
        end: new Date(latest.endTimeUtc).toLocaleString(),
      })
    : t("reverseEtl.copyJobs.lastRunStarted", { status: latest.status, start });
};

export const CopyJobsTab: React.FC<{ databaseId: string; containerId: string }> = ({ databaseId, containerId }) => {
  const controller = useRef<AbortController>();
  const refreshButton = useRef<HTMLButtonElement>(null);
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
  const { portal } = getFabricEndpoints();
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
          setError(err);
        }
      }
    },
    [updateRow],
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
                setWorkspacesFailed((count) => count + 1);
                break;
            }
          },
          signal,
        );
      } catch (err) {
        if (!signal.aborted) {
          failed = true;
          setError(err);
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
    [getTarget, readLatest],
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
    [getTarget, jobs, scan],
  );
  useEffect(() => {
    if (autoOpen) {
      setAutoOpen(undefined);
      if (!useSidePanel.getState().isOpen && !promptOpen) {
        openPanel(autoOpen.draft);
      }
    }
  }, [autoOpen, openPanel, promptOpen]);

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
        setError(err);
      }
    }
  };

  const renderTable = (entries: ListedJob[]) => (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHeaderCell>{t("reverseEtl.copyJobs.name")}</TableHeaderCell>
          <TableHeaderCell>{t("reverseEtl.copyJobs.workspace")}</TableHeaderCell>
          <TableHeaderCell>{t("reverseEtl.copyJobs.source")}</TableHeaderCell>
          <TableHeaderCell>{t("reverseEtl.copyJobs.connection")}</TableHeaderCell>
          <TableHeaderCell>{t("reverseEtl.copyJobs.lastRun")}</TableHeaderCell>
          <TableHeaderCell>{actionsLabel}</TableHeaderCell>
        </TableRow>
      </TableHeader>
      <TableBody>
        {entries.map(({ row, latest, busy }) => {
          const { workspace, job, sourceItem, summary, activity, connection } = row;
          const href = `${portal}/groups/${workspace.id}/copyjobs/${job.id}`;
          const item = sourceItem?.displayName ?? summary.sourceItemId ?? "";
          const table = activity.schema ? `${activity.schema}.${activity.table}` : activity.table;
          return (
            <TableRow
              key={`${workspace.id}/${job.id}`}
              aria-selected={selectedId === job.id}
              appearance={selectedId === job.id ? "brand" : "none"}
            >
              <TableCell>
                <Link href={href} target="_blank" rel="noopener noreferrer">
                  {job.displayName}
                </Link>
              </TableCell>
              <TableCell>{workspace.displayName}</TableCell>
              <TableCell>{`${item} / ${table}`}</TableCell>
              <TableCell>{connection?.displayName ?? ""}</TableCell>
              <TableCell>{lastRunText(latest)}</TableCell>
              <TableCell>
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
                      <MenuItemLink href={href} target="_blank" rel="noopener noreferrer">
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
      </TableBody>
    </Table>
  );

  const unconfirmed = jobs.filter((job) => job.unconfirmed);
  return (
    <CosmosFluentProvider style={{ padding: 16, overflow: "auto", height: "100%" }}>
      <Toolbar aria-label={t("reverseEtl.copyJobs.tabTitle")} style={{ gap: 8 }}>
        <Button onClick={() => (draft ? setPromptOpen(true) : openPanel())}>
          {t("reverseEtl.copyJobs.newCopyJob")}
        </Button>
        <Button
          ref={refreshButton}
          onClick={() => {
            setSelectedId(undefined);
            void scan();
          }}
        >
          {t("common.refresh")}
        </Button>
        <Link href={`${portal}/groups/me/gateways`} target="_blank" rel="noopener noreferrer">
          {t("reverseEtl.copyJobs.manageConnections")}
        </Link>
        {isTestTokenAllowed() && (
          <Link
            as="button"
            onClick={() =>
              useSidePanel
                .getState()
                .openSidePanel(
                  t("reverseEtl.title"),
                  <ReverseEtlPanel databaseId={databaseId} containerId={containerId} />,
                  "600px",
                )
            }
          >
            {t("reverseEtl.copyJobs.setTestTokens")}
          </Link>
        )}
      </Toolbar>
      {deleteRow && (
        <DeleteCopyJobDialog
          row={deleteRow}
          target={getTarget()}
          onCancel={() => setDeleteRow(undefined)}
          onDeleted={(cleanupError) => {
            setJobs((current) => current.filter(({ row }) => row !== deleteRow));
            setDeleteRow(undefined);
            setError(cleanupError);
            refreshButton.current?.focus();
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
      {scanning && <Spinner size="small" label={progress && t("reverseEtl.copyJobs.progress", progress)} />}
      {error !== undefined && error !== null && (
        <MessageBar intent="error">
          <MessageBarBody>
            {error instanceof Error ? error.message : stringifyError(error)}{" "}
            {error instanceof FabricAuthenticationRequiredError && (
              <Button size="small" onClick={() => scan(true)}>
                {t("reverseEtl.checks.authorize")}
              </Button>
            )}
          </MessageBarBody>
        </MessageBar>
      )}
      {draft?.source && (
        <MessageBar>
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
            })}{" "}
            <Button size="small" onClick={() => openPanel(draft)}>
              {t("reverseEtl.resume.resume")}
            </Button>{" "}
            <Button
              size="small"
              onClick={() => {
                discardDraft(getTarget());
                setDraft(undefined);
              }}
            >
              {t("reverseEtl.resume.discard")}
            </Button>
          </MessageBarBody>
        </MessageBar>
      )}
      {renderTable(jobs.filter((job) => !job.unconfirmed))}
      {unconfirmed.length > 0 && (
        <>
          <h3>{t("reverseEtl.copyJobs.unconfirmedTitle")}</h3>
          <p>{t("reverseEtl.copyJobs.unconfirmedHint")}</p>
          {renderTable(unconfirmed)}
        </>
      )}
      {!scanning && !error && !jobs.length && <p>{t("reverseEtl.copyJobs.empty")}</p>}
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
