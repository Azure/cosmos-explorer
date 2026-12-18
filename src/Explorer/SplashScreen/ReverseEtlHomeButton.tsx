import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Dropdown,
  Field,
  MessageBar,
  MessageBarBody,
  Option,
  Spinner,
  Text,
} from "@fluentui/react-components";
import Fabric48Color from "@fabric-msft/svg-icons/Fabric48Color";
import { SplashScreenButton } from "Explorer/SplashScreen/SplashScreenButton";
import { t } from "Localization/t";
import React, { useCallback, useRef, useState } from "react";

const describeError = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export interface ReverseEtlHomeContainer {
  id: string;
  open: () => void;
}

export interface ReverseEtlHomeDatabase {
  id: string;
  loadContainers: () => Promise<ReverseEtlHomeContainer[]>;
}

interface ReverseEtlHomeButtonProps {
  databases: ReverseEtlHomeDatabase[];
  onError: (error: unknown) => void;
}

export const ReverseEtlHomeButton: React.FC<ReverseEtlHomeButtonProps> = ({ databases, onError }) => {
  const [open, setOpen] = useState(false);
  const [databaseId, setDatabaseId] = useState("");
  const [containerId, setContainerId] = useState("");
  const [containers, setContainers] = useState<ReverseEtlHomeContainer[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>();
  const loadRequest = useRef(0);

  const selectDatabase = useCallback(
    async (nextDatabaseId: string) => {
      const request = ++loadRequest.current;
      const database = databases.find((candidate) => candidate.id === nextDatabaseId);
      setDatabaseId(nextDatabaseId);
      setContainerId("");
      setContainers([]);
      setError(undefined);
      if (!database) {
        return;
      }

      setLoading(true);
      try {
        const loaded = await database.loadContainers();
        if (request === loadRequest.current) {
          setContainers(loaded);
          if (loaded.length === 1) {
            setContainerId(loaded[0].id);
          }
        }
      } catch (loadError) {
        if (request === loadRequest.current) {
          onError(loadError);
          setError(loadError);
        }
      } finally {
        if (request === loadRequest.current) {
          setLoading(false);
        }
      }
    },
    [databases, onError],
  );

  const showPicker = () => {
    setOpen(true);
    setDatabaseId("");
    setContainerId("");
    setContainers([]);
    setError(undefined);
    if (databases.length === 1) {
      void selectDatabase(databases[0].id);
    }
  };

  const selectedDatabase = databases.find((database) => database.id === databaseId);
  const selectedContainer = containers.find((container) => container.id === containerId);

  return (
    <>
      <SplashScreenButton
        imgSrc=""
        icon={<Fabric48Color aria-hidden />}
        title={t("reverseEtl.copyJobs.menuLabel")}
        description={t("reverseEtl.home.description")}
        onClick={showPicker}
      />
      <Dialog
        open={open}
        onOpenChange={(_, data) => {
          setOpen(data.open);
        }}
      >
        <DialogSurface>
          <DialogBody>
            <DialogTitle>{t("reverseEtl.home.title")}</DialogTitle>
            <DialogContent>
              <Text block>{t("reverseEtl.home.instructions")}</Text>
              {error !== undefined && (
                <MessageBar intent="error">
                  <MessageBarBody>{describeError(error)}</MessageBarBody>
                </MessageBar>
              )}
              <Field label={t("reverseEtl.home.database")}>
                <Dropdown
                  inlinePopup
                  value={selectedDatabase?.id ?? ""}
                  selectedOptions={databaseId ? [databaseId] : []}
                  onOptionSelect={(_, data) => {
                    if (data.optionValue) {
                      void selectDatabase(data.optionValue);
                    }
                  }}
                >
                  {databases.map((database) => (
                    <Option key={database.id} value={database.id}>
                      {database.id}
                    </Option>
                  ))}
                </Dropdown>
              </Field>
              <Field label={t("reverseEtl.home.container")}>
                <Dropdown
                  inlinePopup
                  disabled={!databaseId || loading}
                  value={selectedContainer?.id ?? ""}
                  selectedOptions={containerId ? [containerId] : []}
                  onOptionSelect={(_, data) => setContainerId(data.optionValue ?? "")}
                >
                  {containers.map((container) => (
                    <Option key={container.id} value={container.id}>
                      {container.id}
                    </Option>
                  ))}
                </Dropdown>
              </Field>
              {loading && <Spinner size="small" label={t("reverseEtl.home.loadingContainers")} />}
            </DialogContent>
            <DialogActions>
              <Button
                appearance="primary"
                disabled={!selectedContainer}
                onClick={() => {
                  if (selectedContainer) {
                    setOpen(false);
                    selectedContainer.open();
                  }
                }}
              >
                {t("reverseEtl.home.open")}
              </Button>
              <Button onClick={() => setOpen(false)}>{t("common.cancel")}</Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </>
  );
};
