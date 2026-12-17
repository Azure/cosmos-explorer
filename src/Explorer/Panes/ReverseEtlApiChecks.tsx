import {
  Badge,
  Button,
  Dropdown,
  Input,
  Label,
  Option,
  Spinner,
  Text,
  makeStyles,
  tokens,
  useId,
} from "@fluentui/react-components";
import { CheckmarkCircle16Filled, DismissCircle16Filled } from "@fluentui/react-icons";
import { logError } from "Common/Logger";
import { stringifyError } from "Common/stringifyError";
import { t } from "Localization/t";
import { userContext } from "UserContext";
import {
  acquireToken,
  FabricAuthenticationRequiredError,
  listFabricWorkspaces,
  TokenResource,
} from "Utils/FabricWorkspaces";
import {
  buildCopyJobContent,
  cancelJobInstance,
  ColumnInfo,
  ConnectionCredential,
  createCopyJob,
  createCosmosConnection,
  DefinitionPart,
  deleteConnection,
  deleteCopyJob,
  deprovisionWorkspaceIdentity,
  describeCopyJobContent,
  FabricApiError,
  FabricConnection,
  FabricItem,
  getCopyJobDefinition,
  getCosmosConnectionType,
  getOneLakeColumns,
  getWarehouseEndpoint,
  getWorkspaceIdentity,
  hasWorkspaceIdentity,
  provisionWorkspaceIdentity,
  isConnectionForAccount,
  listConnections,
  listItems,
  listJobInstances,
  listLakehouseTables,
  listOneLakeTables,
  OneLakeTable,
  runCopyJob,
  testItemPrefix,
  updateCopyJobDefinition,
} from "Utils/ReverseEtlApi";
import { getContainerAccess, grantContainerWriteAccess, removeAllAccess } from "Utils/ReverseEtlCosmosAccess";
import React, { useEffect, useRef, useState } from "react";

const useStyles = makeStyles({
  section: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS,
    marginBottom: tokens.spacingVerticalL,
  },
  row: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalXXS },
  rowHeader: { display: "flex", alignItems: "center", gap: tokens.spacingHorizontalS, flexWrap: "wrap" },
  status: { display: "flex", alignItems: "flex-start", gap: tokens.spacingHorizontalXS, overflowWrap: "anywhere" },
  ok: { color: tokens.colorPaletteGreenForeground1, flexShrink: 0, marginTop: "2px" },
  error: { color: tokens.colorPaletteRedForeground1, flexShrink: 0, marginTop: "2px" },
  columns: { margin: 0, paddingLeft: tokens.spacingHorizontalXL },
  definition: {
    margin: 0,
    maxHeight: "320px",
    overflow: "auto",
    padding: tokens.spacingHorizontalS,
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    whiteSpace: "pre",
    backgroundColor: tokens.colorNeutralBackground3,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
  },
});

const DefinitionPartView: React.FC<{ part: DefinitionPart }> = ({ part }) => {
  const styles = useStyles();
  const [copied, setCopied] = useState(false);
  return (
    <div className={styles.row}>
      <div className={styles.rowHeader}>
        <Text size={200} weight="semibold">
          {part.path}
        </Text>
        <Button
          size="small"
          appearance="subtle"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(part.content);
              setCopied(true);
            } catch (error) {
              // The Portal iframe may not grant clipboard access; the text can still be selected manually.
              logError(`Copy definition: ${describeError(error)}`, "ReverseEtlApiChecks");
            }
          }}
        >
          {copied ? t("reverseEtl.checks.copied") : t("reverseEtl.checks.copyDefinition", { path: part.path })}
        </Button>
      </div>
      <pre
        className={styles.definition}
        tabIndex={0}
        aria-label={t("reverseEtl.checks.definitionPart", { path: part.path })}
      >
        {part.content}
      </pre>
    </div>
  );
};

type CheckStatus =
  | { state: "idle" }
  | { state: "running" }
  | { state: "ok"; info: string }
  | { state: "error"; message: string; authorize?: TokenResource };

// What a control is for: creating and running a copy job, or only exercising an API.
type Purpose = "copy" | "copyEither" | "optional" | "check";

const purposeBadges: Record<Purpose, { label: () => string; appearance: "filled" | "tint" | "outline" }> = {
  copy: { label: () => t("reverseEtl.checks.purposeCopy"), appearance: "filled" },
  copyEither: { label: () => t("reverseEtl.checks.purposeCopyEither"), appearance: "tint" },
  optional: { label: () => t("reverseEtl.checks.purposeOptional"), appearance: "outline" },
  check: { label: () => t("reverseEtl.checks.purposeCheck"), appearance: "outline" },
};

const PurposeBadge: React.FC<{ purpose: Purpose }> = ({ purpose }) => {
  const badge = purposeBadges[purpose];
  return (
    <Badge
      size="small"
      appearance={badge.appearance}
      color={purpose === "check" || purpose === "optional" ? "informative" : "brand"}
    >
      {badge.label()}
    </Badge>
  );
};

interface CheckRowProps {
  label: string;
  scope: string;
  purpose: Purpose;
  resource?: TokenResource;
  disabled?: boolean;
  hint?: string;
  onRun: (signal: AbortSignal) => Promise<string>;
  signal: () => AbortSignal;
}

const describeError = (error: unknown): string => {
  const message = error instanceof Error ? error.message : stringifyError(error);
  return error instanceof FabricApiError && error.requestId
    ? `${message} · ${t("reverseEtl.checks.requestId", { id: error.requestId })}`
    : message;
};

const CheckRow: React.FC<CheckRowProps> = ({
  label,
  scope,
  purpose,
  resource = "fabric",
  disabled,
  hint,
  onRun,
  signal,
}) => {
  const styles = useStyles();
  const [status, setStatus] = useState<CheckStatus>({ state: "idle" });

  const run = async (): Promise<void> => {
    const currentSignal = signal();
    setStatus({ state: "running" });
    try {
      const info = await onRun(currentSignal);
      if (!currentSignal.aborted) {
        setStatus({ state: "ok", info });
      }
    } catch (error) {
      if (!currentSignal.aborted) {
        const message = describeError(error);
        logError(`${label}: ${message}`, "ReverseEtlApiChecks");
        setStatus({
          state: "error",
          message,
          authorize: error instanceof FabricAuthenticationRequiredError ? resource : undefined,
        });
      }
    }
  };

  const authorize = async (target: TokenResource): Promise<void> => {
    try {
      await acquireToken(target, true);
      setStatus({ state: "idle" });
    } catch (error) {
      setStatus({ state: "error", message: describeError(error) });
    }
  };

  return (
    <div className={styles.row}>
      <div className={styles.rowHeader}>
        <Button size="small" disabled={disabled || status.state === "running"} onClick={run}>
          {label}
        </Button>
        <PurposeBadge purpose={purpose} />
        <Text size={200}>{scope}</Text>
        {status.state === "running" && <Spinner size="extra-tiny" aria-label={t("reverseEtl.checks.running")} />}
      </div>
      {hint && <Text size={200}>{hint}</Text>}
      {status.state === "ok" && (
        <div className={styles.status} role="status">
          <CheckmarkCircle16Filled className={styles.ok} aria-label={t("reverseEtl.checks.succeeded")} />
          <Text size={200}>{status.info}</Text>
        </div>
      )}
      {status.state === "error" && (
        <div className={styles.status} role="alert">
          <DismissCircle16Filled className={styles.error} aria-label={t("reverseEtl.checks.failed")} />
          <Text size={200}>{status.message}</Text>
          {status.authorize && (
            <Button size="small" appearance="transparent" onClick={() => authorize(status.authorize as TokenResource)}>
              {t("reverseEtl.checks.authorize")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
};

interface PickerProps<T> {
  label: string;
  purpose: Purpose;
  items: T[];
  selected?: T;
  onSelect: (item: T) => void;
  getKey: (item: T) => string;
  getText: (item: T) => string;
}

const Picker = <T,>({
  label,
  purpose,
  items,
  selected,
  onSelect,
  getKey,
  getText,
}: PickerProps<T>): JSX.Element | null => {
  const styles = useStyles();
  const labelId = useId("reverse-etl-picker");
  // The badge sits beside the label, not inside it, so the dropdown's accessible name stays the label.
  return items.length === 0 ? null : (
    <div className={styles.row}>
      <div className={styles.rowHeader}>
        <Label id={labelId} size="small">
          {label}
        </Label>
        <PurposeBadge purpose={purpose} />
      </div>
      <Dropdown
        aria-labelledby={labelId}
        // The host Fluent v8 Panel traps focus, so a portaled listbox closes as soon as it opens.
        inlinePopup
        size="small"
        placeholder={t("reverseEtl.checks.select")}
        value={selected ? getText(selected) : ""}
        selectedOptions={selected ? [getKey(selected)] : []}
        onOptionSelect={(_, data) => {
          const item = items.find((candidate) => getKey(candidate) === data.optionValue);
          if (item) {
            onSelect(item);
          }
        }}
      >
        {items.map((item) => (
          <Option key={getKey(item)} value={getKey(item)}>
            {getText(item)}
          </Option>
        ))}
      </Dropdown>
    </div>
  );
};

const tableKey = (table: OneLakeTable): string => (table.schema ? `${table.schema}.${table.name}` : table.name);
// "schema.table" or just "table" (then the default schema applies).
const parseTableName = (text: string, defaultSchema: string): OneLakeTable | undefined => {
  const trimmed = text.trim();
  const dot = trimmed.indexOf(".");
  const [schema, name] =
    dot > 0 ? [trimmed.slice(0, dot).trim(), trimmed.slice(dot + 1).trim()] : [defaultSchema, trimmed];
  return name ? { schema, name } : undefined;
};
// Fabric job times are UTC but may omit the zone designator.
const formatUtc = (value?: string): string | undefined => {
  if (!value) {
    return undefined;
  }
  const date = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value}Z`);
  return Number.isNaN(date.getTime()) ? undefined : date.toLocaleTimeString();
};
// Fabric's connection type names aren't documented (we've seen "Lakehouse" and "Warehouse"), so match loosely.
const isLakehouseConnection = (connection: FabricConnection): boolean => /lakehouse/i.test(connection.type);
const isWarehouseConnection = (connection: FabricConnection): boolean => /warehouse/i.test(connection.type);
const testName = (): string => `${testItemPrefix} ${new Date().toISOString().replace(/[:.]/g, "-")}`;

export interface ReverseEtlApiChecksProps {
  isOpen: boolean;
  databaseId: string;
  containerId: string;
}

export const ReverseEtlApiChecks: React.FC<ReverseEtlApiChecksProps> = ({ isOpen, databaseId, containerId }) => {
  const styles = useStyles();
  const controller = useRef(new AbortController());
  const [workspaces, setWorkspaces] = useState<FabricItem[]>([]);
  const [workspace, setWorkspace] = useState<FabricItem>();
  const [sources, setSources] = useState<FabricItem[]>([]);
  const [source, setSource] = useState<FabricItem>();
  const [tables, setTables] = useState<OneLakeTable[]>([]);
  const [table, setTable] = useState<OneLakeTable>();
  const [typedTable, setTypedTable] = useState("");
  const typedTableId = useId("reverse-etl-typed-table");
  const [columns, setColumns] = useState<ColumnInfo[]>([]);
  const [credential, setCredential] = useState<ConnectionCredential>("OAuth2");
  // What the last access check found for the workspace identity on this container.
  const [identityAccess, setIdentityAccess] = useState<{ principalId: string; canWrite: boolean }>();
  // Whether the selected workspace has a workspace identity, once a step has found out.
  const [identityExists, setIdentityExists] = useState<boolean>();
  const [connectionId, setConnectionId] = useState<string>();
  const [copyJobId, setCopyJobId] = useState<string>();
  const [runId, setRunId] = useState<string>();
  const [configured, setConfigured] = useState(false);
  const [copyJobs, setCopyJobs] = useState<FabricItem[]>([]);
  const [inspected, setInspected] = useState<FabricItem>();
  const [definition, setDefinition] = useState<DefinitionPart[]>([]);
  const [connections, setConnections] = useState<FabricConnection[]>([]);
  const [destination, setDestination] = useState<FabricConnection>();
  const [sourceConnection, setSourceConnection] = useState<FabricConnection>();

  useEffect(() => {
    controller.current = new AbortController();
    return () => controller.current.abort();
  }, [isOpen]);

  const signal = () => controller.current.signal;
  const fabric = () => acquireToken("fabric");
  const storage = () => acquireToken("storage");
  const credentials: { type: ConnectionCredential; label: string }[] = [
    { type: "OAuth2", label: t("reverseEtl.checks.callerIdentity") },
    { type: "WorkspaceIdentity", label: t("reverseEtl.checks.workspaceIdentity") },
  ];

  const selectWorkspace = (item?: FabricItem) => {
    setWorkspace(item);
    setIdentityAccess(undefined);
    setIdentityExists(undefined);
    setSources([]);
    setSource(undefined);
    setTables([]);
    setTable(undefined);
    setTypedTable("");
    setColumns([]);
    setCopyJobId(undefined);
    setConfigured(false);
    setRunId(undefined);
    setCopyJobs([]);
    setInspected(undefined);
    setDefinition([]);
  };

  const selectSource = (item?: FabricItem) => {
    setSource(item);
    setTables([]);
    setTable(undefined);
    setTypedTable("");
    setColumns([]);
    // A lakehouse connection can't serve a warehouse, and vice versa.
    setSourceConnection(undefined);
  };

  const workspaceId = workspace?.id ?? "";
  const sourceId = source?.id ?? "";
  const copyJob = copyJobId ?? "";
  const documentEndpoint = userContext.databaseAccount?.properties?.documentEndpoint ?? "";
  const accountId = userContext.databaseAccount?.id ?? "";
  // Fabric names a workspace identity after its workspace.
  const workspaceName = workspace?.displayName ?? workspaceId;
  const accountConnections = connections.filter((item) => isConnectionForAccount(item, documentEndpoint));
  const noSourceConnection: FabricConnection = {
    id: "",
    displayName: t("reverseEtl.checks.noSourceConnection"),
    type: "",
  };
  const isWarehouse = source?.type === "Warehouse";
  // A picked table wins; otherwise use the typed name, so no Storage token is needed to list tables.
  const copyTable = table ?? parseTableName(typedTable, isWarehouse ? "dbo" : "");
  const sourceConnections = [
    noSourceConnection,
    ...connections.filter(isWarehouse ? isWarehouseConnection : isLakehouseConnection),
  ];
  const canBuildContent = !!source && !!copyTable && !!destination;
  const canUpdateDefinition = !!copyJobId && canBuildContent;
  const missingForContent = [
    !copyTable && t(isWarehouse ? "reverseEtl.checks.missingWarehouseTable" : "reverseEtl.checks.missingTable"),
    !destination && t("reverseEtl.checks.missingDestination"),
  ].filter((reason): reason is string => !!reason);
  const missingForDefinition = [!copyJobId && t("reverseEtl.checks.missingCopyJob"), ...missingForContent].filter(
    (reason): reason is string => !!reason,
  );
  const definitionPlan = () =>
    t("reverseEtl.checks.updateDefinitionPlan", {
      table: tableKey(copyTable as OneLakeTable),
      source: source?.displayName ?? "",
      databaseId,
      containerId,
      connection: destination?.displayName ?? "",
    });

  // Builds the copy job content for the picked source and destination; refuses a workspace identity connection
  // when the workspace has no identity, because that copy can't write to Cosmos DB.
  const buildContent = async (fabricToken: string, abort: AbortSignal): Promise<Record<string, unknown>> => {
    const selected = source as FabricItem;
    const connection = destination as FabricConnection;
    const content = buildCopyJobContent({
      workspaceId,
      source:
        selected.type === "Warehouse"
          ? {
              type: "Warehouse",
              id: selected.id,
              endpoint: await getWarehouseEndpoint(fabricToken, workspaceId, selected.id, abort),
            }
          : { type: "Lakehouse", id: selected.id },
      table: copyTable as OneLakeTable,
      sourceConnectionId: sourceConnection?.id,
      cosmosConnectionId: connection.id,
      databaseId,
      containerId,
    });
    if (
      connection.credentialType === "WorkspaceIdentity" &&
      !(await hasWorkspaceIdentity(fabricToken, workspaceId, abort))
    ) {
      throw new Error(
        t("reverseEtl.checks.workspaceIdentityMissing", {
          connection: connection.displayName,
          workspace: workspace?.displayName ?? workspaceId,
        }),
      );
    }
    return content;
  };

  // An accepted write can still leave another definition in place, so read back what Fabric stored.
  const storedSummary = async (fabricToken: string, jobId: string, abort: AbortSignal): Promise<string | undefined> => {
    const stored = (await getCopyJobDefinition(fabricToken, workspaceId, jobId, abort)).find(
      (part) => part.path === "copyjob-content.json",
    );
    return stored ? describeCopyJobContent(stored.content) : undefined;
  };

  return (
    <section aria-label={t("reverseEtl.checks.title")}>
      <Text weight="semibold" block>
        {t("reverseEtl.checks.title")}
      </Text>
      <Text size={200} block>
        {t("reverseEtl.checks.instructions")}
      </Text>
      <Text size={200} block>
        {t("reverseEtl.checks.createWarning", { prefix: testItemPrefix })}
      </Text>
      <Text size={200} block>
        {t("reverseEtl.checks.purposeLegend")}
      </Text>

      <div className={styles.section}>
        <Text weight="semibold">{t("reverseEtl.checks.sourceHeading")}</Text>
        <CheckRow
          label={t("reverseEtl.checks.listWorkspaces")}
          purpose="copy"
          scope="Workspace.Read.All"
          signal={signal}
          onRun={async (abort) => {
            const result = await listFabricWorkspaces(await fabric(), abort);
            const sorted = result
              .map((item) => ({ ...item, type: "Workspace" }))
              .sort((a, b) => a.displayName.localeCompare(b.displayName));
            setWorkspaces(sorted);
            selectWorkspace(undefined);
            return t("reverseEtl.checks.listWorkspacesResult", { count: sorted.length });
          }}
        />
        <Picker
          label={t("reverseEtl.checks.workspace")}
          purpose="copy"
          items={workspaces}
          selected={workspace}
          onSelect={selectWorkspace}
          getKey={(item) => item.id}
          getText={(item) => item.displayName}
        />
        <CheckRow
          label={t("reverseEtl.checks.listItems")}
          purpose="copy"
          scope="Workspace.Read.All"
          disabled={!workspace}
          signal={signal}
          onRun={async (abort) => {
            const items = await listItems(await fabric(), workspaceId, abort);
            const count = (type: string) => items.filter((item) => item.type === type).length;
            setSources(items.filter((item) => item.type === "Lakehouse" || item.type === "Warehouse"));
            selectSource(undefined);
            setCopyJobs(
              items
                .filter((item) => item.type === "CopyJob")
                .sort((a, b) => a.displayName.localeCompare(b.displayName)),
            );
            setInspected(undefined);
            setDefinition([]);
            return t("reverseEtl.checks.listItemsResult", {
              lakehouses: count("Lakehouse"),
              warehouses: count("Warehouse"),
              copyJobs: count("CopyJob"),
            });
          }}
        />
        <Picker
          label={t("reverseEtl.checks.sourceItem")}
          purpose="copy"
          items={sources}
          selected={source}
          onSelect={selectSource}
          getKey={(item) => item.id}
          getText={(item) => `${item.displayName} (${item.type})`}
        />
        <CheckRow
          label={t("reverseEtl.checks.listLakehouseTables")}
          purpose="copyEither"
          scope="Lakehouse.Read.All"
          disabled={source?.type !== "Lakehouse"}
          signal={signal}
          onRun={async (abort) => {
            const names = await listLakehouseTables(await fabric(), workspaceId, sourceId, abort);
            const listed = names.map((name) => ({ schema: "", name }));
            setTables(listed);
            // A single table is the obvious choice; select it so the next steps are enabled.
            setTable(listed.length === 1 ? listed[0] : undefined);
            setColumns([]);
            return t("reverseEtl.checks.listLakehouseTablesResult", { count: names.length });
          }}
        />
      </div>

      <div className={styles.section}>
        <Text weight="semibold">{t("reverseEtl.checks.columnsHeading")}</Text>
        <CheckRow
          label={t("reverseEtl.checks.listOneLakeTables")}
          purpose="copyEither"
          scope="storage user_impersonation"
          resource="storage"
          disabled={!source}
          signal={signal}
          onRun={async (abort) => {
            const result = await listOneLakeTables(await storage(), workspaceId, sourceId, abort);
            setTables(result.tables);
            setTable(result.tables.length === 1 ? result.tables[0] : undefined);
            setColumns([]);
            return t("reverseEtl.checks.listOneLakeTablesResult", {
              tables: result.tables.length,
              schemas: result.schemas,
            });
          }}
        />
        <Picker
          label={t("reverseEtl.checks.table")}
          purpose="copyEither"
          items={tables}
          selected={table}
          onSelect={(item) => {
            setTable(item);
            setTypedTable("");
            setColumns([]);
          }}
          getKey={tableKey}
          getText={tableKey}
        />
        {source && (
          <div className={styles.row}>
            <div className={styles.rowHeader}>
              <Label htmlFor={typedTableId} size="small">
                {t("reverseEtl.checks.typedTable")}
              </Label>
              <PurposeBadge purpose="copyEither" />
            </div>
            <Input
              id={typedTableId}
              size="small"
              autoComplete="off"
              placeholder={isWarehouse ? "dbo.Medallion" : "publicholidays"}
              value={typedTable}
              onChange={(_, data) => {
                setTypedTable(data.value);
                setTable(undefined);
                setColumns([]);
              }}
            />
            <Text size={200}>{t("reverseEtl.checks.typedTableHint")}</Text>
          </div>
        )}
        <CheckRow
          label={t("reverseEtl.checks.getColumns")}
          purpose="check"
          scope="storage user_impersonation"
          resource="storage"
          disabled={!copyTable}
          hint={copyTable ? undefined : t("reverseEtl.checks.pickTableFirst")}
          signal={signal}
          onRun={async (abort) => {
            const selected = copyTable as OneLakeTable;
            const result = await getOneLakeColumns(
              await storage(),
              workspaceId,
              sourceId,
              // Fabric's List Tables (and a typed name) can omit the schema; OneLake lists those tables under dbo.
              { ...selected, schema: selected.schema || "dbo" },
              abort,
            );
            setColumns(result);
            return t("reverseEtl.checks.getColumnsResult", { count: result.length });
          }}
        />
        {columns.length > 0 && (
          <ul className={styles.columns} aria-label={t("reverseEtl.checks.columns")}>
            {columns.map((column) => (
              <li key={column.name}>
                <Text size={200}>
                  {column.name}: <strong>{column.type}</strong>
                  {column.nullable ? ` · ${t("reverseEtl.checks.nullable")}` : ""}
                </Text>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className={styles.section}>
        <Text weight="semibold">{t("reverseEtl.checks.connectionHeading")}</Text>
        <CheckRow
          label={t("reverseEtl.checks.getConnectionType")}
          purpose="check"
          scope="Connection.ReadWrite.All"
          signal={signal}
          onRun={async (abort) => {
            const type = await getCosmosConnectionType(await fabric(), abort);
            if (!type) {
              throw new Error(t("reverseEtl.checks.connectionTypeMissing"));
            }
            return t("reverseEtl.checks.getConnectionTypeResult", {
              type: type.type,
              credentials: type.credentialTypes.join(", "),
            });
          }}
        />
        <CheckRow
          label={t("reverseEtl.checks.listConnections")}
          purpose="copy"
          scope="Connection.ReadWrite.All"
          signal={signal}
          onRun={async (abort) => {
            const result = await listConnections(await fabric(), abort);
            setConnections(result);
            setDestination(undefined);
            setSourceConnection(undefined);
            return t("reverseEtl.checks.listConnectionsResult", {
              total: result.length,
              cosmos: result.filter((item) => item.type === "CosmosDB").length,
              account: result.filter((item) => isConnectionForAccount(item, documentEndpoint)).length,
              lakehouse: result.filter(isLakehouseConnection).length,
              warehouse: result.filter(isWarehouseConnection).length,
            });
          }}
        />
        <Picker
          label={t("reverseEtl.checks.destinationConnection")}
          purpose="copy"
          items={accountConnections}
          selected={destination}
          onSelect={(item: FabricConnection) => setDestination(item)}
          getKey={(item) => item.id}
          getText={(item) => (item.credentialType ? `${item.displayName} (${item.credentialType})` : item.displayName)}
        />
        {connections.length > 0 && (
          <Picker
            label={t("reverseEtl.checks.sourceConnection")}
            purpose="optional"
            items={sourceConnections}
            selected={sourceConnection ?? noSourceConnection}
            onSelect={(item) => setSourceConnection(item.id ? item : undefined)}
            getKey={(item) => item.id || "none"}
            getText={(item) =>
              item.credentialType ? `${item.displayName} (${item.credentialType})` : item.displayName
            }
          />
        )}
        <Picker
          label={t("reverseEtl.checks.credential")}
          purpose="optional"
          items={credentials}
          selected={credentials.find((item) => item.type === credential)}
          onSelect={(item) => setCredential(item.type)}
          getKey={(item) => item.type}
          getText={(item) => item.label}
        />
        {(credential === "WorkspaceIdentity" || destination?.credentialType === "WorkspaceIdentity") && (
          <>
            <CheckRow
              label={t("reverseEtl.checks.createWorkspaceIdentity")}
              purpose="optional"
              scope="Workspace.ReadWrite.All"
              disabled={!workspace || identityExists === true}
              hint={t("reverseEtl.checks.createWorkspaceIdentityHint")}
              signal={signal}
              onRun={async (abort) => {
                const { identity, created } = await provisionWorkspaceIdentity(await fabric(), workspaceId, abort);
                setIdentityExists(!!identity || undefined);
                setIdentityAccess(undefined);
                if (!identity) {
                  return t("reverseEtl.checks.workspaceIdentityPending", { workspace: workspaceName });
                }
                return t(
                  created ? "reverseEtl.checks.workspaceIdentityCreated" : "reverseEtl.checks.workspaceIdentityExists",
                  {
                    workspace: workspaceName,
                    applicationId: identity.applicationId,
                  },
                );
              }}
            />
            <CheckRow
              label={t("reverseEtl.checks.checkIdentityAccess")}
              purpose="optional"
              scope="Workspace.Read.All · Azure: sqlRoleAssignments/read"
              disabled={!workspace}
              hint={workspace ? undefined : t("reverseEtl.checks.checkIdentityAccessNeedsWorkspace")}
              signal={signal}
              onRun={async (abort) => {
                setIdentityAccess(undefined);
                const identity = await getWorkspaceIdentity(await fabric(), workspaceId, abort);
                setIdentityExists(!!identity);
                if (!identity) {
                  throw new Error(t("reverseEtl.checks.noWorkspaceIdentity", { workspace: workspaceName }));
                }
                const access = await getContainerAccess(
                  accountId,
                  identity.servicePrincipalId,
                  databaseId,
                  containerId,
                  abort,
                );
                setIdentityAccess({ principalId: identity.servicePrincipalId, canWrite: access.canWrite });
                if (!access.canWrite) {
                  throw new Error(
                    t("reverseEtl.checks.identityCannotWrite", {
                      workspace: workspaceName,
                      databaseId,
                      containerId,
                      roles: access.roles.length ? access.roles.join(", ") : t("reverseEtl.checks.noRoles"),
                    }),
                  );
                }
                return t("reverseEtl.checks.identityCanWrite", {
                  workspace: workspaceName,
                  databaseId,
                  containerId,
                  roles: access.roles.join(", "),
                });
              }}
            />
            <CheckRow
              label={t("reverseEtl.checks.grantIdentityAccess")}
              purpose="optional"
              scope="Azure: sqlRoleAssignments/write"
              disabled={!identityAccess || identityAccess.canWrite}
              hint={t("reverseEtl.checks.grantIdentityAccessHint", { databaseId, containerId })}
              signal={signal}
              onRun={async (abort) => {
                const { principalId } = identityAccess as { principalId: string };
                await grantContainerWriteAccess(accountId, principalId, databaseId, containerId, abort);
                setIdentityAccess({ principalId, canWrite: true });
                return t("reverseEtl.checks.identityAccessGranted", {
                  workspace: workspaceName,
                  databaseId,
                  containerId,
                });
              }}
            />
            <CheckRow
              label={t("reverseEtl.checks.removeIdentityAccess")}
              purpose="check"
              scope="Workspace.Read.All · Azure: sqlRoleAssignments/delete"
              disabled={!workspace || identityExists === false}
              hint={t("reverseEtl.checks.removeIdentityAccessHint")}
              signal={signal}
              onRun={async (abort) => {
                const identity = await getWorkspaceIdentity(await fabric(), workspaceId, abort);
                setIdentityExists(!!identity);
                if (!identity) {
                  throw new Error(t("reverseEtl.checks.noWorkspaceIdentity", { workspace: workspaceName }));
                }
                const scopes = await removeAllAccess(accountId, identity.servicePrincipalId, abort);
                setIdentityAccess({ principalId: identity.servicePrincipalId, canWrite: false });
                // Show scopes relative to the account, for example "/dbs/ef12/colls/orders".
                const relative = scopes.map((scope) =>
                  scope.toLowerCase().startsWith(accountId.toLowerCase())
                    ? scope.slice(accountId.length) || "/"
                    : scope,
                );
                return relative.length
                  ? t("reverseEtl.checks.identityAccessRemoved", {
                      workspace: workspaceName,
                      count: relative.length,
                      scopes: relative.join(", "),
                    })
                  : t("reverseEtl.checks.identityHadNoAccess", { workspace: workspaceName });
              }}
            />
            <CheckRow
              label={t("reverseEtl.checks.deleteWorkspaceIdentity")}
              purpose="check"
              scope="Workspace.ReadWrite.All"
              disabled={!workspace || identityExists === false}
              hint={t("reverseEtl.checks.deleteWorkspaceIdentityHint")}
              signal={signal}
              onRun={async (abort) => {
                const deleted = await deprovisionWorkspaceIdentity(await fabric(), workspaceId, abort);
                setIdentityAccess(undefined);
                if (!deleted) {
                  return t("reverseEtl.checks.workspaceIdentityDeletePending", { workspace: workspaceName });
                }
                setIdentityExists(false);
                return t("reverseEtl.checks.workspaceIdentityDeleted", { workspace: workspaceName });
              }}
            />
          </>
        )}
        <CheckRow
          label={t("reverseEtl.checks.createConnection")}
          purpose="optional"
          scope="Connection.ReadWrite.All"
          disabled={!!connectionId}
          hint={
            credential === "WorkspaceIdentity"
              ? t("reverseEtl.checks.workspaceIdentityHint")
              : t("reverseEtl.checks.callerIdentityHint")
          }
          signal={signal}
          onRun={async (abort) => {
            if (!documentEndpoint) {
              throw new Error(t("reverseEtl.checks.noEndpoint"));
            }
            const name = testName();
            const id = await createCosmosConnection(await fabric(), name, documentEndpoint, credential, abort);
            const created = {
              id,
              displayName: name,
              type: "CosmosDB",
              path: documentEndpoint,
              credentialType: credential,
            };
            setConnectionId(id);
            setConnections((current) => [...current, created]);
            // The user just created it for this copy, so use it; Update copy job definition still checks that a
            // workspace identity exists before using a workspace identity connection.
            setDestination(created);
            return t("reverseEtl.checks.created", { id });
          }}
        />
        <CheckRow
          label={t("reverseEtl.checks.deleteConnection")}
          purpose="check"
          scope="Connection.ReadWrite.All"
          disabled={!connectionId}
          signal={signal}
          onRun={async (abort) => {
            await deleteConnection(await fabric(), connectionId as string, abort);
            setConnections((current) => current.filter((item) => item.id !== connectionId));
            setDestination((current) => (current?.id === connectionId ? undefined : current));
            setConnectionId(undefined);
            return t("reverseEtl.checks.deleted");
          }}
        />
      </div>

      <div className={styles.section}>
        <Text weight="semibold">{t("reverseEtl.checks.copyJobHeading")}</Text>
        <CheckRow
          label={t("reverseEtl.checks.createCopyJob")}
          purpose="copy"
          scope="CopyJob.ReadWrite.All"
          disabled={!workspace || !!copyJobId}
          signal={signal}
          onRun={async (abort) => {
            const id = await createCopyJob(await fabric(), workspaceId, testName(), abort);
            if (!id) {
              throw new Error(t("reverseEtl.checks.createCopyJobPending"));
            }
            setCopyJobId(id);
            setConfigured(false);
            setRunId(undefined);
            return t("reverseEtl.checks.created", { id });
          }}
        />
        <CheckRow
          label="Create test copy job with definition"
          purpose="copy"
          scope={isWarehouse ? "CopyJob.ReadWrite.All, Warehouse.Read.All" : "CopyJob.ReadWrite.All"}
          disabled={!workspace || !!copyJobId || !canBuildContent}
          hint={
            canBuildContent
              ? definitionPlan()
              : `Can't create a configured copy job yet: ${missingForContent.join("; ")}.`
          }
          signal={signal}
          onRun={async (abort) => {
            const fabricToken = await fabric();
            const content = await buildContent(fabricToken, abort);
            const id = await createCopyJob(fabricToken, workspaceId, testName(), abort, { content });
            if (!id) {
              throw new Error(t("reverseEtl.checks.createCopyJobPending"));
            }
            setCopyJobId(id);
            setRunId(undefined);
            const summary = await storedSummary(fabricToken, id, abort);
            setConfigured(!!summary);
            if (!summary) {
              throw new Error(
                `Created ${id}, but the stored definition has no source table and destination container, so Fabric ignored the definition sent with the create request.`,
              );
            }
            return `Created ${id} with its definition: ${summary}`;
          }}
        />
        <CheckRow
          label={t("reverseEtl.checks.updateDefinition")}
          purpose="copy"
          scope={isWarehouse ? "CopyJob.ReadWrite.All, Warehouse.Read.All" : "CopyJob.ReadWrite.All"}
          disabled={!canUpdateDefinition}
          hint={
            canUpdateDefinition
              ? definitionPlan()
              : t("reverseEtl.checks.updateDefinitionNeeds", { missing: missingForDefinition.join("; ") })
          }
          signal={signal}
          onRun={async (abort) => {
            const fabricToken = await fabric();
            const content = await buildContent(fabricToken, abort);
            const status = await updateCopyJobDefinition(fabricToken, workspaceId, copyJob, content, abort);
            const summary = await storedSummary(fabricToken, copyJob, abort);
            if (!summary) {
              throw new Error(t("reverseEtl.checks.definitionNotStored", { status }));
            }
            setConfigured(true);
            return t("reverseEtl.checks.definitionStored", { status, summary });
          }}
        />
        <CheckRow
          label={t("reverseEtl.checks.runCopyJob")}
          purpose="copy"
          scope="CopyJob.Execute.All"
          disabled={!configured}
          hint={copyJobId && !configured ? t("reverseEtl.checks.runNeedsDefinition") : undefined}
          signal={signal}
          onRun={async (abort) =>
            t("reverseEtl.checks.accepted", { status: await runCopyJob(await fabric(), workspaceId, copyJob, abort) })
          }
        />
        <CheckRow
          label={t("reverseEtl.checks.getRunStatus")}
          purpose="optional"
          scope="CopyJob.ReadWrite.All"
          disabled={!copyJobId}
          signal={signal}
          onRun={async (abort) => {
            const latest = (await listJobInstances(await fabric(), workspaceId, copyJob, abort))[0];
            const time = new Date().toLocaleTimeString();
            setRunId(latest?.id);
            if (!latest) {
              return t("reverseEtl.checks.noRuns", { time });
            }
            const start = formatUtc(latest.startTimeUtc);
            const end = formatUtc(latest.endTimeUtc);
            const details =
              latest.status === "NotStarted"
                ? t("reverseEtl.checks.runQueued")
                : start && end
                ? t("reverseEtl.checks.runEnded", { start, end })
                : start
                ? t("reverseEtl.checks.runStarted", { start })
                : "";
            return latest.failureReason
              ? t("reverseEtl.checks.getRunStatusFailed", {
                  status: latest.status,
                  reason: latest.failureReason,
                  details,
                  time,
                })
              : t("reverseEtl.checks.getRunStatusResult", { status: latest.status, details, time });
          }}
        />
        <CheckRow
          label={t("reverseEtl.checks.cancelRun")}
          purpose="check"
          scope="CopyJob.Execute.All"
          disabled={!runId}
          signal={signal}
          onRun={async (abort) =>
            t("reverseEtl.checks.accepted", {
              status: await cancelJobInstance(await fabric(), workspaceId, copyJob, runId as string, abort),
            })
          }
        />
        <CheckRow
          label={t("reverseEtl.checks.deleteCopyJob")}
          purpose="check"
          scope="CopyJob.ReadWrite.All"
          disabled={!copyJobId}
          signal={signal}
          onRun={async (abort) => {
            await deleteCopyJob(await fabric(), workspaceId, copyJob, abort);
            setCopyJobId(undefined);
            setConfigured(false);
            setRunId(undefined);
            return t("reverseEtl.checks.deleted");
          }}
        />
        <Text size={200} block>
          {t("reverseEtl.checks.inspectHint")}
        </Text>
        <Picker
          label={t("reverseEtl.checks.existingCopyJob")}
          purpose="check"
          items={copyJobs}
          selected={inspected}
          onSelect={(item) => {
            setInspected(item);
            setDefinition([]);
          }}
          getKey={(item) => item.id}
          getText={(item) => item.displayName}
        />
        <CheckRow
          label={t("reverseEtl.checks.getDefinition")}
          purpose="check"
          scope="CopyJob.ReadWrite.All"
          disabled={!inspected}
          signal={signal}
          onRun={async (abort) => {
            setDefinition([]);
            const parts = await getCopyJobDefinition(await fabric(), workspaceId, (inspected as FabricItem).id, abort);
            setDefinition(parts);
            return t("reverseEtl.checks.getDefinitionResult", {
              count: parts.length,
              paths: parts.map((part) => part.path).join(", "),
            });
          }}
        />
        {definition.map((part) => (
          <DefinitionPartView key={part.path} part={part} />
        ))}
      </div>
    </section>
  );
};
