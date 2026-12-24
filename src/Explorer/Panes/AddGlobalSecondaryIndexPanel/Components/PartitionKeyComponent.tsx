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

const isIdPartitionKeyPath = (path: string | undefined): boolean =>
  path?.trim() === GlobalSecondaryIndexIdPartitionKeyPath;

// In hierarchical mode, the last sub-partition key is the locked /id level.
export const hasDuplicateIdPartitionKeyLevel = (
  partitionKey: string | undefined,
  subPartitionKeys: string[],
): boolean =>
  subPartitionKeys.length > 0 && [partitionKey, ...subPartitionKeys.slice(0, -1)].some(isIdPartitionKeyPath);

export interface PartitionKeyComponentProps {
  partitionKey?: string;
  setPartitionKey: React.Dispatch<React.SetStateAction<string>>;
  subPartitionKeys: string[];
  setSubPartitionKeys: React.Dispatch<React.SetStateAction<string[]>>;
  useHashV1: boolean;
}

export const PartitionKeyComponent = (props: PartitionKeyComponentProps): JSX.Element => {
  const { partitionKey, setPartitionKey, subPartitionKeys, setSubPartitionKeys, useHashV1 } = props;

  const isHierarchical = subPartitionKeys.length > 0;
  const userSubPartitionKeys = subPartitionKeys.slice(0, -1);

  // Once the first key is no longer /id, /id becomes the locked last hierarchical level.
  const syncIdPartitionKeyLevel = (firstPartitionKey: string): void => {
    if (useHashV1) {
      return;
    }
    if (!isHierarchical && !isIdPartitionKeyPath(firstPartitionKey)) {
      setSubPartitionKeys([GlobalSecondaryIndexIdPartitionKeyPath]);
    } else if (isHierarchical && userSubPartitionKeys.length === 0 && isIdPartitionKeyPath(firstPartitionKey)) {
      setSubPartitionKeys([]);
    }
  };

  const partitionKeyValueOnChange = (value: string): void => {
    const updatedPartitionKey = !partitionKey && !value.startsWith("/") ? "/" + value : value;
    setPartitionKey(updatedPartitionKey);
    syncIdPartitionKeyLevel(updatedPartitionKey);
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
    if (!isHierarchical) {
      if (isIdPartitionKeyPath(partitionKey)) {
        setPartitionKey("");
      }
      setSubPartitionKeys([GlobalSecondaryIndexIdPartitionKeyPath]);
      return;
    }
    setSubPartitionKeys([...userSubPartitionKeys, "", GlobalSecondaryIndexIdPartitionKeyPath]);
  };

  const deleteFirstPartitionKey = (): void => {
    if (!isHierarchical) {
      setPartitionKey("");
      syncIdPartitionKeyLevel("");
    } else if (userSubPartitionKeys.length === 0) {
      setPartitionKey(GlobalSecondaryIndexIdPartitionKeyPath);
      setSubPartitionKeys([]);
    } else {
      setPartitionKey(userSubPartitionKeys[0]);
      setSubPartitionKeys([...userSubPartitionKeys.slice(1), GlobalSecondaryIndexIdPartitionKeyPath]);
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
        <IconButton iconProps={{ iconName: "Delete" }} style={{ height: 27 }} onClick={deleteFirstPartitionKey} />
      </Stack>
      {userSubPartitionKeys.map((subPartitionKey: string, subPartitionKeyIndex: number) => {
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
              placeholder={
                subPartitionKeyIndex === 1
                  ? t("panes.addGlobalSecondaryIndex.partitionKeyPlaceholderThird")
                  : getPartitionKeyPlaceHolder(subPartitionKeyIndex)
              }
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
      {isHierarchical && (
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
            readOnly
            disabled
          />
        </Stack>
      )}
      <Stack className="panelGroupSpacing">
        <DefaultButton
          styles={{ root: { padding: 0, width: 200, height: 30 }, label: { fontSize: 12 } }}
          hidden={useHashV1}
          disabled={subPartitionKeys.length >= Constants.BackendDefaults.maxNumMultiHashPartition}
          onClick={addHierarchicalPartitionKey}
        >
          Add hierarchical partition key
        </DefaultButton>
        {subPartitionKeys.length > 0 && (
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
