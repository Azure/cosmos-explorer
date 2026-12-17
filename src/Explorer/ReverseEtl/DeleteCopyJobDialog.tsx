import {
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  MessageBar,
  MessageBarBody,
  Spinner,
} from "@fluentui/react-components";
import { stringifyError } from "Common/stringifyError";
import { t } from "Localization/t";
import { acquireToken } from "Utils/FabricWorkspaces";
import { FabricConnection, deleteConnection, deleteCopyJob, getWorkspaceIdentity } from "Utils/ReverseEtlApi";
import { getRoleAssignmentPermissions, removeContainerAccess } from "Utils/ReverseEtlCosmosAccess";
import React, { useEffect, useRef, useState } from "react";
import { CopyJobRow, readWorkspaceCopyJobs } from "./copyJobScan";
import { reportError } from "./reportError";
import { ContainerTarget } from "./types";

export interface DeleteCopyJobDialogProps {
  row: CopyJobRow;
  target: ContainerTarget;
  onDeleted: (cleanupError?: unknown) => void;
  onCancel: () => void;
}

export const DeleteCopyJobDialog: React.FC<DeleteCopyJobDialogProps> = ({
  row,
  target: { accountId, databaseId, containerId },
  onDeleted,
  onCancel,
}) => {
  const controller = useRef<AbortController>();
  const [options, setOptions] = useState<{ connection?: FabricConnection; principalId?: string }>();
  const [deleteConnectionChecked, setDeleteConnectionChecked] = useState(false);
  const [removeAccessChecked, setRemoveAccessChecked] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<unknown>();

  useEffect(() => {
    const active = new AbortController();
    controller.current = active;
    const { signal } = active;
    const check = async () => {
      setOptions(undefined);
      setDeleteConnectionChecked(false);
      setRemoveAccessChecked(false);
      setError(undefined);
      try {
        const token = await acquireToken("fabric");
        const jobs = await readWorkspaceCopyJobs(token, row.workspace.id, signal);
        const identity = await getWorkspaceIdentity(token, row.workspace.id, signal);
        const permissions = await getRoleAssignmentPermissions(accountId, signal);
        if (signal.aborted) {
          return;
        }
        const others = jobs.filter(({ job }) => job.id.toLowerCase() !== row.job.id.toLowerCase());
        if (
          others.some(
            ({ summary }) =>
              !summary ||
              (summary.destinationContainers.length > 0 &&
                (summary.databaseId === undefined || summary.destinationContainers.includes(undefined))),
          )
        ) {
          setOptions({});
          return;
        }
        const connection = row.connection;
        const sharesConnection = others.some(
          ({ summary }) => summary?.destinationConnectionId?.toLowerCase() === connection?.id.toLowerCase(),
        );
        const sharesContainer = others.some(
          ({ summary }) => summary?.databaseId === databaseId && summary.destinationContainers.includes(containerId),
        );
        setOptions({
          connection: connection?.myRole === "Owner" && !sharesConnection ? connection : undefined,
          principalId: permissions.canDelete && !sharesContainer ? identity?.servicePrincipalId : undefined,
        });
      } catch (err) {
        if (!signal.aborted) {
          reportError(t("reverseEtl.delete.title"), err);
          setOptions({});
          setError(err);
        }
      }
    };
    void check();
    return () => active.abort();
  }, [row, accountId, databaseId, containerId]);

  const confirm = async () => {
    const signal = controller.current?.signal;
    if (!signal || signal.aborted || !options || deleting) {
      return;
    }
    setDeleting(true);
    setError(undefined);
    let token: string;
    try {
      token = await acquireToken("fabric");
      await deleteCopyJob(token, row.workspace.id, row.job.id, signal);
    } catch (err) {
      if (!signal.aborted) {
        reportError(t("reverseEtl.delete.title"), err);
        setError(err);
        setDeleting(false);
      }
      return;
    }
    let cleanupError: unknown;
    try {
      if (deleteConnectionChecked && options.connection) {
        await deleteConnection(token, options.connection.id, signal);
      }
      if (removeAccessChecked && options.principalId) {
        await removeContainerAccess(accountId, options.principalId, databaseId, containerId, signal);
      }
    } catch (err) {
      cleanupError = err;
    }
    if (!signal.aborted) {
      onDeleted(cleanupError);
    }
  };

  return (
    <Dialog open onOpenChange={(_, data) => !data.open && !deleting && onCancel()}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>{t("reverseEtl.delete.title")}</DialogTitle>
          <DialogContent>
            <p>{t("reverseEtl.delete.body", { name: row.job.displayName })}</p>
            {!options && <Spinner size="small" labelPosition="after" label={t("reverseEtl.delete.checking")} />}
            {options?.connection && (
              <div>
                <Checkbox
                  label={t("reverseEtl.delete.deleteConnection", { name: options.connection.displayName })}
                  checked={deleteConnectionChecked}
                  disabled={deleting}
                  onChange={(_, data) => setDeleteConnectionChecked(data.checked === true)}
                />
              </div>
            )}
            {options?.principalId && (
              <div>
                <Checkbox
                  label={t("reverseEtl.delete.removeAccess", { workspace: row.workspace.displayName })}
                  checked={removeAccessChecked}
                  disabled={deleting}
                  onChange={(_, data) => setRemoveAccessChecked(data.checked === true)}
                />
              </div>
            )}
            {(options?.connection || options?.principalId) && (
              <MessageBar intent="warning">
                <MessageBarBody>{t("reverseEtl.delete.warning")}</MessageBarBody>
              </MessageBar>
            )}
            {error !== undefined && error !== null && (
              <MessageBar intent="error">
                <MessageBarBody>{error instanceof Error ? error.message : stringifyError(error)}</MessageBarBody>
              </MessageBar>
            )}
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" disabled={!options || deleting} onClick={confirm}>
              {t("common.delete")}
            </Button>
            <Button disabled={deleting} onClick={onCancel}>
              {t("common.cancel")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
};
