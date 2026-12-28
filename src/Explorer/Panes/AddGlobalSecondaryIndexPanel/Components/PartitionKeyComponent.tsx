import {
  DefaultButton,
  DirectionalHint,
  Icon,
  IconButton,
  Link,
  MessageBar,
  MessageBarType,
  Stack,
  Text,
  TooltipHost,
} from "@fluentui/react";
import * as Constants from "Common/Constants";
import {
  getPartitionKeyName,
  getPartitionKeyPlaceHolder,
  getPartitionKeyTooltipText,
} from "Explorer/Panes/AddCollectionPanel/AddCollectionPanelUtility";
import { t } from "Localization/t";
import React from "react";

// Locked last level of a global secondary index hierarchical partition key.
export const GlobalSecondaryIndexIdPartitionKeyPath = "/id";

// The locked /id level counts toward the hierarchical partition key limit.
const maxUserSubPartitionKeys = Constants.BackendDefaults.maxNumMultiHashPartition - 1;

const isIdPartitionKeyPath = (path: string | undefined): boolean =>
  path?.trim() === GlobalSecondaryIndexIdPartitionKeyPath;

// /id is derived rather than stored, so it can't be lost when the legacy hash option is toggled.
// Legacy hash doesn't support hierarchical keys, so only the first key is used while it's on.
export const getGlobalSecondaryIndexPartitionKeyPaths = (
  partitionKey: string | undefined,
  subPartitionKeys: string[],
  useHashV1: boolean,
): string[] => {
  const firstPartitionKeyPath = partitionKey?.trim() ?? "";
  return useHashV1
    ? [firstPartitionKeyPath]
    : [firstPartitionKeyPath, ...subPartitionKeys.map((path) => path.trim()), GlobalSecondaryIndexIdPartitionKeyPath];
};

export const hasDuplicateIdPartitionKeyLevel = (partitionKeyPaths: string[]): boolean =>
  partitionKeyPaths.filter(isIdPartitionKeyPath).length > 1;

export interface PartitionKeyComponentProps {
  partitionKey?: string;
  setPartitionKey: React.Dispatch<React.SetStateAction<string>>;
  subPartitionKeys: string[];
  setSubPartitionKeys: React.Dispatch<React.SetStateAction<string[]>>;
  useHashV1: boolean;
}

export const PartitionKeyComponent = (props: PartitionKeyComponentProps): JSX.Element => {
  const { partitionKey, setPartitionKey, subPartitionKeys, setSubPartitionKeys, useHashV1 } = props;
  const deleteLevelLabel = t("panes.addGlobalSecondaryIndex.partitionKeyDeleteLevelAriaLabel");

  // Partition key paths must start with "/", including when an existing value is replaced.
  const toPartitionKeyPath = (value: string): string => (value && !value.startsWith("/") ? "/" + value : value);

  const partitionKeyValueOnChange = (value: string): void => {
    setPartitionKey(toPartitionKeyPath(value));
  };

  const subPartitionKeysValueOnChange = (value: string, index: number): void => {
    const updatedSubPartitionKeys: string[] = [...subPartitionKeys];
    updatedSubPartitionKeys[index] = toPartitionKeyPath(value.trim());
    setSubPartitionKeys(updatedSubPartitionKeys);
  };

  const hierarchyLevelIndent = (
    <div
      style={{
        width: "20px",
        border: "solid",
        borderWidth: "0px 0px 1px 1px",
        marginRight: "5px",
      }}
    ></div>
  );

  return (
    <Stack>
      <MessageBar
        messageBarType={MessageBarType.info}
        messageBarIconProps={{ iconName: "InfoSolid" }}
        styles={({ theme }) => ({
          root: { marginBottom: 8, minHeight: 36, backgroundColor: theme.palette.themeLighter, borderRadius: 4 },
          icon: { color: theme.palette.themePrimary },
          text: { color: theme.palette.themeDarker },
        })}
      >
        {t("panes.addGlobalSecondaryIndex.partitionKeyInfo")}{" "}
        <Link href="https://aka.ms/cosmos-db-gsi-best-practices" target="_blank" rel="noopener noreferrer">
          {t("common.learnMore")}.
        </Link>
      </MessageBar>
      <Stack horizontal>
        <span className="mandatoryStar">*&nbsp;</span>
        <Text className="panelTextBold" variant="small">
          Partition key
        </Text>
        <TooltipHost directionalHint={DirectionalHint.bottomLeftEdge} content={getPartitionKeyTooltipText()}>
          <Icon iconName="Info" className="panelInfoIcon" tabIndex={0} />
        </TooltipHost>
      </Stack>

      <input
        type="text"
        id="addGlobalSecondaryIndex-partitionKeyValue"
        aria-required
        required
        size={40}
        className="panelTextField"
        placeholder={getPartitionKeyPlaceHolder()}
        aria-label={getPartitionKeyName()}
        pattern=".*"
        value={partitionKey}
        style={{ marginBottom: 8 }}
        onChange={(event: React.ChangeEvent<HTMLInputElement>) => {
          partitionKeyValueOnChange(event.target.value);
        }}
      />
      {!useHashV1 &&
        subPartitionKeys.map((subPartitionKey: string, subPartitionKeyIndex: number) => {
          return (
            <Stack style={{ marginBottom: 8 }} key={`uniqueKey${subPartitionKeyIndex}`} horizontal>
              {hierarchyLevelIndent}
              <input
                type="text"
                id="addGlobalSecondaryIndex-partitionKeyValue"
                key={`addGlobalSecondaryIndex-partitionKeyValue_${subPartitionKeyIndex}`}
                aria-required
                required
                size={40}
                tabIndex={subPartitionKeyIndex > 0 ? 1 : 0}
                className="panelTextField"
                autoComplete="off"
                placeholder={getPartitionKeyPlaceHolder(subPartitionKeyIndex)}
                aria-label={getPartitionKeyName()}
                pattern={".*"}
                title={""}
                value={subPartitionKey}
                onChange={(event: React.ChangeEvent<HTMLInputElement>) => {
                  subPartitionKeysValueOnChange(event.target.value, subPartitionKeyIndex);
                }}
              />
              <IconButton
                iconProps={{ iconName: "Delete" }}
                ariaLabel={deleteLevelLabel}
                title={deleteLevelLabel}
                style={{ height: 27 }}
                onClick={() => {
                  const updatedSubPartitionKeys = subPartitionKeys.filter(
                    (_, subPartitionKeyIndexToRemove) => subPartitionKeyIndex !== subPartitionKeyIndexToRemove,
                  );
                  setSubPartitionKeys(updatedSubPartitionKeys);
                }}
              />
            </Stack>
          );
        })}
      {!useHashV1 && (
        <Stack style={{ marginBottom: 8 }} horizontal>
          {hierarchyLevelIndent}
          <input
            type="text"
            id="addGlobalSecondaryIndex-partitionKeyIdLevel"
            size={40}
            className="panelTextField"
            aria-label={t("panes.addGlobalSecondaryIndex.partitionKeyIdLevelAriaLabel")}
            title={t("panes.addGlobalSecondaryIndex.partitionKeyIdLevelTitle")}
            value={GlobalSecondaryIndexIdPartitionKeyPath}
            style={{ color: "var(--colorNeutralForegroundDisabled)", cursor: "default" }}
            readOnly
          />
        </Stack>
      )}
      <Stack className="panelGroupSpacing">
        <DefaultButton
          styles={{ root: { padding: 0, width: 200, height: 30 }, label: { fontSize: 12 } }}
          hidden={useHashV1}
          disabled={subPartitionKeys.length >= maxUserSubPartitionKeys}
          onClick={() => setSubPartitionKeys([...subPartitionKeys, ""])}
        >
          Add hierarchical partition key
        </DefaultButton>
        {!useHashV1 && (
          <Text variant="small" style={{ color: "var(--colorNeutralForeground1)" }}>
            <Icon iconName="InfoSolid" className="removeIcon" tabIndex={0} /> This feature allows you to partition your
            data with up to three levels of keys for better data distribution. Requires .NET V3, Java V4 SDK, or preview
            JavaScript V3 SDK.{" "}
            <Link href="https://aka.ms/cosmos-hierarchical-partitioning" target="_blank">
              Learn more
            </Link>
          </Text>
        )}
      </Stack>
    </Stack>
  );
};
