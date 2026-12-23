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

export const GlobalSecondaryIndexIdPartitionKeyPath = "/id";

// The locked /id level counts toward the hierarchical partition key limit.
const maxUserSubPartitionKeys = Constants.BackendDefaults.maxNumMultiHashPartition - 1;

const isIdPartitionKeyPath = (path: string | undefined): boolean =>
  path?.trim() === GlobalSecondaryIndexIdPartitionKeyPath;

// Derived from state so the locked /id level can't drift out of sync (e.g. when toggling the legacy hash option).
export const shouldShowIdPartitionKeyLevel = (
  partitionKey: string | undefined,
  subPartitionKeys: string[],
  useHashV1: boolean,
): boolean => !useHashV1 && (subPartitionKeys.length > 0 || !isIdPartitionKeyPath(partitionKey));

export const getGlobalSecondaryIndexPartitionKeyPaths = (
  partitionKey: string | undefined,
  subPartitionKeys: string[],
  useHashV1: boolean,
): string[] => {
  const userPartitionKeyPaths = [partitionKey?.trim() ?? "", ...subPartitionKeys.map((path) => path.trim())];
  return shouldShowIdPartitionKeyLevel(partitionKey, subPartitionKeys, useHashV1)
    ? [...userPartitionKeyPaths, GlobalSecondaryIndexIdPartitionKeyPath]
    : userPartitionKeyPaths;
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
  const showIdPartitionKeyLevel = shouldShowIdPartitionKeyLevel(partitionKey, subPartitionKeys, useHashV1);
  const deleteLevelLabel = t("panes.addGlobalSecondaryIndex.partitionKeyDeleteLevelAriaLabel");

  const partitionKeyValueOnChange = (value: string): void => {
    if (!partitionKey && !value.startsWith("/")) {
      setPartitionKey("/" + value);
    } else {
      setPartitionKey(value);
    }
  };

  const subPartitionKeysValueOnChange = (value: string, index: number): void => {
    const updatedSubPartitionKeys: string[] = [...subPartitionKeys];
    if (!updatedSubPartitionKeys[index] && !value.startsWith("/")) {
      updatedSubPartitionKeys[index] = "/" + value.trim();
    } else {
      updatedSubPartitionKeys[index] = value.trim();
    }
    setSubPartitionKeys(updatedSubPartitionKeys);
  };

  const addHierarchicalPartitionKey = (): void => {
    if (!showIdPartitionKeyLevel) {
      setPartitionKey("");
    } else {
      setSubPartitionKeys([...subPartitionKeys, ""]);
    }
  };

  const deleteFirstPartitionKey = (): void => {
    if (!showIdPartitionKeyLevel) {
      setPartitionKey("");
    } else if (subPartitionKeys.length === 0) {
      setPartitionKey(GlobalSecondaryIndexIdPartitionKeyPath);
    } else {
      setPartitionKey(subPartitionKeys[0]);
      setSubPartitionKeys(subPartitionKeys.slice(1));
    }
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

      <Stack style={{ marginBottom: 8 }} horizontal>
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
          onChange={(event: React.ChangeEvent<HTMLInputElement>) => {
            partitionKeyValueOnChange(event.target.value);
          }}
        />
        <IconButton
          iconProps={{ iconName: "Delete" }}
          ariaLabel={deleteLevelLabel}
          title={deleteLevelLabel}
          style={{ height: 27 }}
          onClick={deleteFirstPartitionKey}
        />
      </Stack>
      {subPartitionKeys.map((subPartitionKey: string, subPartitionKeyIndex: number) => {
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
      {showIdPartitionKeyLevel && (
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
            aria-readonly
          />
        </Stack>
      )}
      <Stack className="panelGroupSpacing">
        <DefaultButton
          styles={{ root: { padding: 0, width: 200, height: 30 }, label: { fontSize: 12 } }}
          hidden={useHashV1}
          disabled={subPartitionKeys.length >= maxUserSubPartitionKeys}
          onClick={addHierarchicalPartitionKey}
        >
          Add hierarchical partition key
        </DefaultButton>
        {showIdPartitionKeyLevel && (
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
