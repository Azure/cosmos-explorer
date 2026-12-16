import {
  Button,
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
  const [jobs, setJobs] = useState<ListedJob[]>([]);
  const [selectedId, setSelectedId] = useState<string>();
  const [scanning, setScanning] = useState(true);
  const [progress, setProgress] = useState<{ scanned: number; total: number }>();
  const [unreadable, setUnreadable] = useState(0);
  const [workspacesFailed, setWorkspacesFailed] = useState(0);
  const [error, setError] = useState<unknown>();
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
          setError(err);
        }
      } finally {
        if (!signal.aborted) {
          setScanning(false);
        }
      }
    },
    [getTarget, readLatest],
  );

  useEffect(() => {
    void scan();
    return () => controller.current?.abort();
  }, [scan]);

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
        <Button
          onClick={() =>
            useSidePanel.getState().openSidePanel(
              t("reverseEtl.copyJobs.newCopyJob"),
              <CreateCopyJobPanel
                target={getTarget()}
                accountName={userContext.databaseAccount?.name ?? ""}
                existingRows={jobs.filter((job) => !job.unconfirmed).map((job) => job.row)}
                onFinished={({ copyJobId, viewJob }) => {
                  useSidePanel.getState().closeSidePanel();
                  if (copyJobId) {
                    if (viewJob) {
                      setSelectedId(copyJobId);
                    }
                    void scan();
                  }
                }}
              />,
              "600px",
            )
          }
        >
          {t("reverseEtl.copyJobs.newCopyJob")}
        </Button>
        <Button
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
