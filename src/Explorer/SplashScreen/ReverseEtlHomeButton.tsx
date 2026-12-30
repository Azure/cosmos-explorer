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
  Link,
  Listbox,
  makeStyles,
  MessageBar,
  MessageBarBody,
  Option,
  Spinner,
  Text,
  tokens,
} from "@fluentui/react-components";
import Fabric48Color from "@fabric-msft/svg-icons/Fabric48Color";
import { SplashScreenButton } from "Explorer/SplashScreen/SplashScreenButton";
import { t } from "Localization/t";
import React, { useCallback, useRef, useState } from "react";

const describeError = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const useStyles = makeStyles({
  surface: { padding: tokens.spacingHorizontalXXXL },
  content: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
  },
  label: { padding: 0 },
  containerList: {
    maxHeight: "min(240px, 35vh)",
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke1}`,
    borderRadius: tokens.borderRadiusMedium,
  },
  createContainerLink: { display: "block", marginTop: tokens.spacingVerticalS },
  actions: { marginTop: tokens.spacingVerticalL },
});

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
  onCreateContainer: (databaseId: string) => Promise<void>;
}

export const ReverseEtlHomeButton: React.FC<ReverseEtlHomeButtonProps> = ({
  databases,
  onError,
  onCreateContainer,
}) => {
  const styles = useStyles();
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

  const closePicker = () => {
    ++loadRequest.current;
    setLoading(false);
    setOpen(false);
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
          if (!data.open) {
            closePicker();
          }
        }}
      >
        <DialogSurface className={styles.surface}>
          <DialogBody>
            <DialogTitle>{t("reverseEtl.home.title")}</DialogTitle>
            <DialogContent className={styles.content}>
              <Text block>{t("reverseEtl.home.instructions")}</Text>
              {error !== undefined && (
                <MessageBar intent="error">
                  <MessageBarBody>{describeError(error)}</MessageBarBody>
                </MessageBar>
              )}
              <Field label={{ children: t("reverseEtl.home.database"), className: styles.label }}>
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
              <Field label={{ children: t("reverseEtl.home.container"), className: styles.label }}>
                {(fieldProps) => (
                  <>
                    <Listbox
                      {...fieldProps}
                      key={databaseId}
                      className={styles.containerList}
                      aria-disabled={!selectedDatabase || undefined}
                      tabIndex={selectedDatabase ? 0 : -1}
                      selectedOptions={containerId ? [containerId] : []}
                      onOptionSelect={(_, { optionValue }) => setContainerId(optionValue ?? "")}
                    >
                      {containers.map((container) => (
                        <Option key={container.id} value={container.id}>
                          {container.id}
                        </Option>
                      ))}
                    </Listbox>
                    <Link
                      className={styles.createContainerLink}
                      href="#"
                      aria-disabled={!selectedDatabase}
                      tabIndex={selectedDatabase ? 0 : -1}
                      onClick={(event: React.MouseEvent) => {
                        event.preventDefault();
                        if (selectedDatabase) {
                          closePicker();
                          void onCreateContainer(selectedDatabase.id).catch(onError);
                        }
                      }}
                    >
                      {t("reverseEtl.home.createContainer")}
                    </Link>
                  </>
                )}
              </Field>
              {loading && <Spinner size="small" label={t("reverseEtl.home.loadingContainers")} />}
            </DialogContent>
            <DialogActions className={styles.actions}>
              <Button
                appearance="primary"
                disabled={!selectedContainer}
                onClick={() => {
                  if (selectedContainer) {
                    closePicker();
                    selectedContainer.open();
                  }
                }}
              >
                {t("reverseEtl.home.open")}
              </Button>
              <Button onClick={closePicker}>{t("common.cancel")}</Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </>
  );
};
