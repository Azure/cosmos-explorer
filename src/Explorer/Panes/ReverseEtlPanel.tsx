import { Button, MessageBar, MessageBarBody, Spinner, Text } from "@fluentui/react-components";
import { logError } from "Common/Logger";
import { stringifyError } from "Common/stringifyError";
import { CosmosFluentProvider } from "Explorer/Theme/ThemeUtil";
import { t } from "Localization/t";
import {
  acquireFabricToken,
  FabricAuthenticationRequiredError,
  FabricWorkspace,
  listFabricWorkspaces,
} from "Utils/FabricWorkspaces";
import { useSidePanel } from "hooks/useSidePanel";
import React, { useEffect, useRef, useState } from "react";

export interface ReverseEtlPanelProps {
  databaseId: string;
  containerId: string;
}

export const ReverseEtlPanel: React.FC<ReverseEtlPanelProps> = ({ databaseId, containerId }) => {
  const isOpen = useSidePanel((state) => state.isOpen);
  const closeSidePanel = useSidePanel((state) => state.closeSidePanel);
  const [workspaces, setWorkspaces] = useState<FabricWorkspace[]>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [authenticationRequired, setAuthenticationRequired] = useState(false);
  const pendingRequest = useRef<AbortController>();

  useEffect(() => {
    setWorkspaces(undefined);
    setError(undefined);
    setAuthenticationRequired(false);
    setLoading(false);
    return () => pendingRequest.current?.abort();
  }, [databaseId, containerId, isOpen]);

  const fetchWorkspaces = async (interactive = false): Promise<void> => {
    if (pendingRequest.current && !pendingRequest.current.signal.aborted) {
      return;
    }
    const controller = new AbortController();
    pendingRequest.current = controller;
    setLoading(true);
    setError(undefined);
    setWorkspaces(undefined);
    setAuthenticationRequired(false);
    try {
      const token = await acquireFabricToken(interactive);
      if (controller.signal.aborted) {
        return;
      }
      const result = await listFabricWorkspaces(token, controller.signal);
      if (!controller.signal.aborted) {
        setWorkspaces(result);
      }
    } catch (fetchError) {
      if (!controller.signal.aborted) {
        const message = fetchError instanceof Error ? fetchError.message : stringifyError(fetchError);
        setError(t("reverseEtl.failed", { message }));
        setAuthenticationRequired(fetchError instanceof FabricAuthenticationRequiredError);
        logError(message, "ReverseEtlPanel");
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
        pendingRequest.current = undefined;
      }
    }
  };

  return (
    <CosmosFluentProvider className="panelFormWrapper">
      <div className="panelMainContent">
        <p>{t("reverseEtl.source", { databaseId, containerId })}</p>
        <p>{t("reverseEtl.description")}</p>
        <Button appearance="primary" disabled={loading} onClick={() => fetchWorkspaces()}>
          {t("reverseEtl.fetchWorkspaces")}
        </Button>
        {loading && <Spinner size="small" label={t("reverseEtl.loading")} />}
        {error && (
          <MessageBar intent="error" role="alert" layout="multiline">
            <MessageBarBody>{error}</MessageBarBody>
          </MessageBar>
        )}
        {authenticationRequired && (
          <Button disabled={loading} onClick={() => fetchWorkspaces(true)}>
            {t("reverseEtl.signIn")}
          </Button>
        )}
        {workspaces && (
          <div aria-live="polite">
            {workspaces.length === 0 ? (
              <p>{t("reverseEtl.empty")}</p>
            ) : (
              <ul aria-label={t("reverseEtl.workspaces")} style={{ paddingLeft: 20, overflowWrap: "anywhere" }}>
                {workspaces.map((workspace) => (
                  <li key={workspace.id}>
                    <Text weight="semibold" block>
                      {workspace.displayName}
                    </Text>
                    <Text block>{workspace.id}</Text>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
      <div className="panelFooter">
        <Button onClick={closeSidePanel}>{t("common.close")}</Button>
      </div>
    </CosmosFluentProvider>
  );
};
