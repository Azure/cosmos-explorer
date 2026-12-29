import { DefaultButton, Dropdown, IDropdownOption, Label, Stack, TextField } from "@fluentui/react";
import { InfoTooltip } from "Common/Tooltip/InfoTooltip";
import { AccountOverride, VectorEmbedding, VectorEmbeddingSource, VectorIndex } from "Contracts/DataModels";
import { CollapsibleSectionComponent } from "Explorer/Controls/CollapsiblePanel/CollapsibleSectionComponent";
import { VectorEmbeddingSourceComponent } from "Explorer/Controls/VectorSearch/VectorEmbeddingSourceComponent";
import {
  getDataTypeOptions,
  getDistanceFunctionOptions,
  getIndexTypeOptions,
  getQuantizerTypeOptions,
  supportsQuantization,
  supportsQuantizationByteSize,
} from "Explorer/Controls/VectorSearch/VectorSearchUtils";
import { dropdownStyles, labelStyles, textFieldStyles } from "Explorer/Controls/VectorSearch/vectorSearchStyles";
import { Keys, t } from "Localization";
import React, { FunctionComponent, useCallback, useState } from "react";
import { isIntegratedEmbeddingEnabled } from "Utils/CapabilityUtils";

const generatePolicyId = (): string =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `vep-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export interface IVectorEmbeddingPoliciesComponentProps {
  vectorEmbeddingsBaseline: VectorEmbedding[];
  vectorEmbeddings: VectorEmbedding[];
  onVectorEmbeddingChange: (
    vectorEmbeddings: VectorEmbedding[],
    vectorIndexingPolicies: VectorIndex[],
    validationPassed: boolean,
  ) => void;
  vectorIndexes?: VectorIndex[];
  discardChanges?: boolean;
  onChangesDiscarded?: () => void;
  isGlobalSecondaryIndexTarget?: boolean;
  targetAccountOverride?: AccountOverride;
}

export interface VectorEmbeddingPolicyData {
  id: string;
  path: string;
  dataType: VectorEmbedding["dataType"];
  distanceFunction: VectorEmbedding["distanceFunction"];
  dimensions: number;
  indexType: VectorIndex["type"] | "none";
  dataTypeError: string;
  pathError: string;
  dimensionsError: string;
  vectorIndexShardKey?: string[];
  indexingSearchListSize?: number;
  indexingSearchListSizeError?: string;
  quantizationByteSize?: number;
  quantizationByteSizeError?: string;
  quantizerType?: VectorIndex["quantizerType"];
  embeddingSource?: VectorEmbeddingSource;
  embeddingSourceValid: boolean;
}

type VectorEmbeddingPolicyProperty = "dataType" | "distanceFunction" | "indexType";
const embeddingSourceSupportedDataTypes: VectorEmbedding["dataType"][] = ["float32", "float16"];

const getEmbeddingSourceDimensionLimit = (modelName: string | undefined): number | undefined => {
  switch (modelName?.trim()) {
    case "text-embedding-3-large":
      return 3072;
    case "text-embedding-3-small":
      return 1536;
    default:
      return undefined;
  }
};

export const VectorEmbeddingPoliciesComponent: FunctionComponent<IVectorEmbeddingPoliciesComponentProps> = ({
  vectorEmbeddingsBaseline,
  vectorEmbeddings,
  vectorIndexes,
  onVectorEmbeddingChange,
  discardChanges,
  onChangesDiscarded,
  isGlobalSecondaryIndexTarget,
  targetAccountOverride,
}): JSX.Element => {
  const isExistingPolicy = (policy: VectorEmbeddingPolicyData): boolean => {
    if (!vectorEmbeddingsBaseline || vectorEmbeddingsBaseline.length === 0) {
      return false;
    }

    return vectorEmbeddingsBaseline.some(
      (baseline) =>
        baseline.path === policy.path &&
        baseline.dataType === policy.dataType &&
        baseline.dimensions === policy.dimensions &&
        baseline.distanceFunction === policy.distanceFunction,
    );
  };

  const onVectorEmbeddingPathError = (path: string, index?: number): string => {
    let error = "";
    if (!path) {
      error = t(Keys.controls.vectorEmbeddingPolicies.pathEmptyError);
    }
    if (
      index >= 0 &&
      vectorEmbeddingPolicyData?.find(
        (vectorEmbedding: VectorEmbeddingPolicyData, dataIndex: number) =>
          dataIndex !== index && vectorEmbedding.path === path,
      )
    ) {
      error = t(Keys.controls.vectorEmbeddingPolicies.pathDuplicateError);
    }
    return error;
  };

  const onVectorEmbeddingDataTypeError = (
    dataType: VectorEmbedding["dataType"],
    embeddingSource?: VectorEmbeddingSource,
  ): string => {
    if (embeddingSource && !embeddingSourceSupportedDataTypes.includes(dataType)) {
      return t(Keys.controls.vectorEmbeddingPolicies.embeddingSourceDataTypeError);
    }
    return "";
  };

  const onVectorEmbeddingDimensionError = (
    dimension: number,
    indexType: VectorIndex["type"] | "none",
    embeddingSource?: VectorEmbeddingSource,
  ): string => {
    let error = "";
    if (dimension <= 0 || dimension > 4096) {
      error = t(Keys.controls.vectorEmbeddingPolicies.dimensionRangeError);
    }
    if (indexType === "flat" && dimension > 505) {
      error = t(Keys.controls.vectorEmbeddingPolicies.dimensionFlatIndexError);
    }
    if (embeddingSource?.modelName === "text-embedding-ada-002" && dimension !== 1536) {
      error = t(Keys.controls.vectorEmbeddingPolicies.adaDimensionError);
    }
    const modelDimensionLimit = getEmbeddingSourceDimensionLimit(embeddingSource?.modelName);
    if (modelDimensionLimit && (dimension <= 0 || dimension > modelDimensionLimit)) {
      error = t(Keys.controls.vectorEmbeddingPolicies.modelDimensionRangeError, {
        max: modelDimensionLimit,
      });
    }
    return error;
  };

  const onQuantizationByteSizeError = (size: number): string => {
    let error = "";
    if (size < 1 || size > 512) {
      error = t(Keys.controls.vectorEmbeddingPolicies.quantizationByteSizeRangeError);
    }
    return error;
  };

  const onIndexingSearchListSizeError = (size: number): string => {
    let error = "";
    if (size < 25 || size > 500) {
      error = t(Keys.controls.vectorEmbeddingPolicies.indexingSearchListSizeRangeError);
    }
    return error;
  };

  const initializeData = (vectorEmbeddings: VectorEmbedding[], vectorIndexes: VectorIndex[]) => {
    const mergedData: VectorEmbeddingPolicyData[] = [];
    vectorEmbeddings?.forEach((embedding) => {
      const matchingIndex = displayIndexes ? vectorIndexes.find((index) => index.path === embedding.path) : undefined;
      const matchingType = matchingIndex?.type;
      const supportsQuantizer = supportsQuantization(matchingType);
      mergedData.push({
        ...embedding,
        id: generatePolicyId(),
        indexType: matchingType || "none",
        indexingSearchListSize: matchingIndex?.indexingSearchListSize || undefined,
        quantizationByteSize: matchingIndex?.quantizationByteSize || undefined,
        quantizerType: supportsQuantizer ? matchingIndex?.quantizerType || "spherical" : undefined,
        vectorIndexShardKey: matchingIndex?.vectorIndexShardKey || undefined,
        pathError: onVectorEmbeddingPathError(embedding.path),
        dataTypeError: onVectorEmbeddingDataTypeError(embedding.dataType, embedding.embeddingSource),
        dimensionsError: onVectorEmbeddingDimensionError(
          embedding.dimensions,
          matchingIndex?.type || "none",
          embedding.embeddingSource,
        ),
        embeddingSource: embedding.embeddingSource,
        embeddingSourceValid: true,
      });
    });

    return mergedData;
  };

  const [displayIndexes] = useState<boolean>(!!vectorIndexes);
  const [vectorEmbeddingPolicyData, setVectorEmbeddingPolicyData] = useState<VectorEmbeddingPolicyData[]>(
    initializeData(vectorEmbeddings, vectorIndexes),
  );

  React.useEffect(() => {
    propagateData();
  }, [vectorEmbeddingPolicyData]);

  React.useEffect(() => {
    if (discardChanges) {
      setVectorEmbeddingPolicyData(initializeData(vectorEmbeddings, vectorIndexes));
      onChangesDiscarded();
    }
  }, [discardChanges]);

  const propagateData = () => {
    const vectorEmbeddings: VectorEmbedding[] = vectorEmbeddingPolicyData.map((policy: VectorEmbeddingPolicyData) => {
      const base: VectorEmbedding = {
        path: policy.path,
        dataType: policy.dataType,
        dimensions: policy.dimensions,
        distanceFunction: policy.distanceFunction,
      };
      if (policy.embeddingSource) {
        base.embeddingSource = policy.embeddingSource;
      }
      return base;
    });
    const vectorIndexes: VectorIndex[] = vectorEmbeddingPolicyData
      .filter((policy: VectorEmbeddingPolicyData) => policy.indexType !== "none")
      .map(
        (policy) =>
          ({
            path: policy.path,
            type: policy.indexType,
            indexingSearchListSize: policy.indexingSearchListSize,
            quantizationByteSize: policy.quantizationByteSize,
            vectorIndexShardKey: policy.vectorIndexShardKey,
            ...(supportsQuantization(policy.indexType) && policy.quantizerType
              ? { quantizerType: policy.quantizerType }
              : {}),
          }) as VectorIndex,
      );
    const validationPassed = vectorEmbeddingPolicyData.every(
      (policy: VectorEmbeddingPolicyData) =>
        policy.pathError === "" &&
        policy.dataTypeError === "" &&
        policy.dimensionsError === "" &&
        policy.embeddingSourceValid,
    );

    onVectorEmbeddingChange(vectorEmbeddings, vectorIndexes, validationPassed);
  };

  const onVectorEmbeddingPathChange = (index: number, event: React.ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value.trim();
    const vectorEmbeddings = [...vectorEmbeddingPolicyData];
    if (!vectorEmbeddings[index]?.path && !value.startsWith("/")) {
      vectorEmbeddings[index].path = "/" + value;
    } else {
      vectorEmbeddings[index].path = value;
    }
    const error = onVectorEmbeddingPathError(value, index);
    vectorEmbeddings[index].pathError = error;
    setVectorEmbeddingPolicyData(vectorEmbeddings);
  };

  const onVectorEmbeddingDimensionsChange = (index: number, event: React.ChangeEvent<HTMLInputElement>) => {
    const value = parseInt(event.target.value.trim()) || 0;
    const vectorEmbeddings = [...vectorEmbeddingPolicyData];
    const vectorEmbedding = vectorEmbeddings[index];
    vectorEmbeddings[index].dimensions = value;
    const error = onVectorEmbeddingDimensionError(value, vectorEmbedding.indexType, vectorEmbedding.embeddingSource);
    vectorEmbeddings[index].dimensionsError = error;
    setVectorEmbeddingPolicyData(vectorEmbeddings);
  };

  const onVectorEmbeddingIndexTypeChange = (index: number, option: IDropdownOption): void => {
    const vectorEmbeddings = [...vectorEmbeddingPolicyData];
    const vectorEmbedding = vectorEmbeddings[index];
    vectorEmbeddings[index].indexType = option.key as never;
    const error = onVectorEmbeddingDimensionError(
      vectorEmbedding.dimensions,
      vectorEmbedding.indexType,
      vectorEmbedding.embeddingSource,
    );
    vectorEmbeddings[index].dimensionsError = error;
    if (vectorEmbedding.indexType === "diskANN") {
      vectorEmbedding.indexingSearchListSize = 100;
    } else {
      vectorEmbedding.indexingSearchListSize = undefined;
    }
    if (supportsQuantization(vectorEmbedding.indexType)) {
      vectorEmbedding.quantizerType = vectorEmbedding.quantizerType || "spherical";
    } else {
      vectorEmbedding.quantizerType = undefined;
    }
    if (!supportsQuantizationByteSize(vectorEmbedding.quantizerType)) {
      vectorEmbedding.quantizationByteSize = undefined;
    }
    setVectorEmbeddingPolicyData(vectorEmbeddings);
  };

  const onQuantizerTypeChange = (index: number, option: IDropdownOption): void => {
    const vectorEmbeddings = [...vectorEmbeddingPolicyData];
    const quantizerType = option.key as VectorIndex["quantizerType"];
    vectorEmbeddings[index].quantizerType = quantizerType;
    if (!supportsQuantizationByteSize(quantizerType)) {
      vectorEmbeddings[index].quantizationByteSize = undefined;
    }
    setVectorEmbeddingPolicyData(vectorEmbeddings);
  };

  const onQuantizationByteSizeChange = (index: number, event: React.ChangeEvent<HTMLInputElement>) => {
    const value = parseInt(event.target.value.trim()) || 0;
    const vectorEmbeddings = [...vectorEmbeddingPolicyData];
    vectorEmbeddings[index].quantizationByteSize = value;
    vectorEmbeddings[index].quantizationByteSizeError = onQuantizationByteSizeError(value);
    setVectorEmbeddingPolicyData(vectorEmbeddings);
  };

  const onIndexingSearchListSizeChange = (index: number, event: React.ChangeEvent<HTMLInputElement>) => {
    const value = parseInt(event.target.value.trim()) || 0;
    const vectorEmbeddings = [...vectorEmbeddingPolicyData];
    vectorEmbeddings[index].indexingSearchListSize = value;
    vectorEmbeddings[index].indexingSearchListSizeError = onIndexingSearchListSizeError(value);
    setVectorEmbeddingPolicyData(vectorEmbeddings);
  };

  const onShardKeyChange = (index: number, event: React.ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value.trim();
    const vectorEmbeddings = [...vectorEmbeddingPolicyData];
    if (!vectorEmbeddings[index]?.vectorIndexShardKey?.[0] && !value.startsWith("/")) {
      vectorEmbeddings[index].vectorIndexShardKey = ["/" + value];
    } else {
      vectorEmbeddings[index].vectorIndexShardKey = [value];
    }
    setVectorEmbeddingPolicyData(vectorEmbeddings);
  };

  const onVectorEmbeddingPolicyChange = (
    index: number,
    option: IDropdownOption,
    property: VectorEmbeddingPolicyProperty,
  ): void => {
    const vectorEmbeddings = [...vectorEmbeddingPolicyData];
    vectorEmbeddings[index][property] = option.key as never;
    if (property === "dataType") {
      vectorEmbeddings[index].dataTypeError = onVectorEmbeddingDataTypeError(
        vectorEmbeddings[index].dataType,
        vectorEmbeddings[index].embeddingSource,
      );
    }
    setVectorEmbeddingPolicyData(vectorEmbeddings);
  };

  const onEmbeddingSourceChange = useCallback(
    (index: number, embeddingSource: VectorEmbeddingSource | undefined, isValid: boolean): void => {
      setVectorEmbeddingPolicyData((prev) => {
        const current = prev[index];
        if (!current) {
          return prev;
        }
        if (current.embeddingSource === embeddingSource && current.embeddingSourceValid === isValid) {
          return prev;
        }
        const next = [...prev];
        const dataType = current.dataType;
        next[index] = {
          ...current,
          dataType,
          dataTypeError: onVectorEmbeddingDataTypeError(dataType, embeddingSource),
          dimensionsError: onVectorEmbeddingDimensionError(current.dimensions, current.indexType, embeddingSource),
          embeddingSource,
          embeddingSourceValid: isValid,
        };
        return next;
      });
    },
    [],
  );

  const onAdd = () => {
    setVectorEmbeddingPolicyData([
      ...vectorEmbeddingPolicyData,
      {
        id: generatePolicyId(),
        path: "",
        dataType: "float32",
        distanceFunction: "euclidean",
        dimensions: 0,
        indexType: "none",
        dataTypeError: "",
        pathError: onVectorEmbeddingPathError(""),
        dimensionsError: onVectorEmbeddingDimensionError(0, "none"),
        embeddingSource: undefined,
        embeddingSourceValid: true,
      },
    ]);
  };

  const onDelete = (index: number) => {
    const vectorEmbeddings = vectorEmbeddingPolicyData.filter((_uniqueKey, j) => index !== j);
    setVectorEmbeddingPolicyData(vectorEmbeddings);
  };

  const getQuantizationByteSizeTooltipContent = (): string => {
    const containerName = isGlobalSecondaryIndexTarget
      ? t(Keys.controls.vectorEmbeddingPolicies.quantizationByteSizeTooltipGlobalSecondaryIndexName)
      : t(Keys.controls.vectorEmbeddingPolicies.quantizationByteSizeTooltipContainerName);
    return t(Keys.controls.vectorEmbeddingPolicies.quantizationByteSizeTooltip, { containerName });
  };

  return (
    <Stack tokens={{ childrenGap: 4 }}>
      {vectorEmbeddingPolicyData &&
        vectorEmbeddingPolicyData.length > 0 &&
        vectorEmbeddingPolicyData.map((vectorEmbeddingPolicy: VectorEmbeddingPolicyData, index: number) => (
          <CollapsibleSectionComponent
            disabled={isExistingPolicy(vectorEmbeddingPolicy)}
            key={vectorEmbeddingPolicy.id}
            isExpandedByDefault={true}
            title={t(Keys.controls.vectorEmbeddingPolicies.vectorEmbeddingTitle, { index: index + 1 })}
            showDelete={true}
            onDelete={() => onDelete(index)}
            disableDelete={false}
            dataTest={`VectorEmbedding/Section/${index + 1}`}
          >
            <Stack horizontal tokens={{ childrenGap: 4 }}>
              <Stack
                styles={{
                  root: {
                    margin: "0 0 6px 20px !important",
                    paddingLeft: 20,
                    width: "80%",
                    borderLeft: "1px solid",
                  },
                }}
              >
                <Stack>
                  <Label disabled={isExistingPolicy(vectorEmbeddingPolicy)} styles={labelStyles}>
                    {t(Keys.controls.vectorEmbeddingPolicies.path)}
                  </Label>
                  <TextField
                    disabled={isExistingPolicy(vectorEmbeddingPolicy)}
                    id={`vector-policy-path-${index + 1}`}
                    data-test={`VectorEmbedding/Path/${index + 1}`}
                    required={true}
                    placeholder="/vector1"
                    styles={textFieldStyles}
                    onChange={(event: React.ChangeEvent<HTMLInputElement>) => onVectorEmbeddingPathChange(index, event)}
                    value={vectorEmbeddingPolicy.path || ""}
                    errorMessage={vectorEmbeddingPolicy.pathError}
                  />
                </Stack>
                <Stack>
                  <Label disabled={isExistingPolicy(vectorEmbeddingPolicy)} styles={labelStyles}>
                    {t(Keys.controls.vectorEmbeddingPolicies.dataType)}
                  </Label>
                  <Dropdown
                    disabled={isExistingPolicy(vectorEmbeddingPolicy)}
                    required={true}
                    styles={dropdownStyles}
                    options={getDataTypeOptions()}
                    selectedKey={vectorEmbeddingPolicy.dataType}
                    onChange={(_event: React.FormEvent<HTMLDivElement>, option: IDropdownOption) =>
                      onVectorEmbeddingPolicyChange(index, option, "dataType")
                    }
                    errorMessage={vectorEmbeddingPolicy.dataTypeError}
                  ></Dropdown>
                </Stack>
                <Stack>
                  <Label disabled={isExistingPolicy(vectorEmbeddingPolicy)} styles={labelStyles}>
                    {t(Keys.controls.vectorEmbeddingPolicies.distanceFunction)}
                  </Label>
                  <Dropdown
                    disabled={isExistingPolicy(vectorEmbeddingPolicy)}
                    required={true}
                    styles={dropdownStyles}
                    options={getDistanceFunctionOptions()}
                    selectedKey={vectorEmbeddingPolicy.distanceFunction}
                    onChange={(_event: React.FormEvent<HTMLDivElement>, option: IDropdownOption) =>
                      onVectorEmbeddingPolicyChange(index, option, "distanceFunction")
                    }
                  ></Dropdown>
                </Stack>
                <Stack>
                  <Label disabled={isExistingPolicy(vectorEmbeddingPolicy)} styles={labelStyles}>
                    {t(Keys.controls.vectorEmbeddingPolicies.dimensions)}
                  </Label>
                  <TextField
                    disabled={isExistingPolicy(vectorEmbeddingPolicy)}
                    id={`vector-policy-dimension-${index + 1}`}
                    data-test={`VectorEmbedding/Dimensions/${index + 1}`}
                    required={true}
                    styles={textFieldStyles}
                    value={String(vectorEmbeddingPolicy.dimensions || 0)}
                    onChange={(event: React.ChangeEvent<HTMLInputElement>) =>
                      onVectorEmbeddingDimensionsChange(index, event)
                    }
                    errorMessage={vectorEmbeddingPolicy.dimensionsError}
                  />
                </Stack>
                {displayIndexes && (
                  <Stack>
                    <Label disabled={isExistingPolicy(vectorEmbeddingPolicy)} styles={labelStyles}>
                      {t(Keys.controls.vectorEmbeddingPolicies.indexType)}
                    </Label>
                    <Dropdown
                      disabled={isExistingPolicy(vectorEmbeddingPolicy)}
                      required={true}
                      styles={dropdownStyles}
                      options={getIndexTypeOptions()}
                      selectedKey={vectorEmbeddingPolicy.indexType}
                      onChange={(_event: React.FormEvent<HTMLDivElement>, option: IDropdownOption) =>
                        onVectorEmbeddingIndexTypeChange(index, option)
                      }
                    ></Dropdown>
                    <Stack style={{ marginLeft: "10px" }}>
                      <Label
                        disabled={
                          isExistingPolicy(vectorEmbeddingPolicy) ||
                          !supportsQuantization(vectorEmbeddingPolicy.indexType)
                        }
                        styles={labelStyles}
                      >
                        {t(Keys.controls.vectorEmbeddingPolicies.quantizerType)}
                        <InfoTooltip>{t(Keys.controls.vectorEmbeddingPolicies.quantizerTypeTooltip)}</InfoTooltip>
                      </Label>
                      <Dropdown
                        disabled={
                          isExistingPolicy(vectorEmbeddingPolicy) ||
                          !supportsQuantization(vectorEmbeddingPolicy.indexType)
                        }
                        id={`vector-policy-quantizerType-${index + 1}`}
                        styles={dropdownStyles}
                        options={getQuantizerTypeOptions()}
                        selectedKey={vectorEmbeddingPolicy.quantizerType ?? null}
                        onChange={(_event: React.FormEvent<HTMLDivElement>, option: IDropdownOption) =>
                          onQuantizerTypeChange(index, option)
                        }
                      />
                    </Stack>
                    <Stack style={{ marginLeft: "10px" }}>
                      <Label
                        disabled={
                          isExistingPolicy(vectorEmbeddingPolicy) ||
                          !supportsQuantization(vectorEmbeddingPolicy.indexType) ||
                          !supportsQuantizationByteSize(vectorEmbeddingPolicy.quantizerType)
                        }
                        styles={labelStyles}
                      >
                        {t(Keys.controls.vectorEmbeddingPolicies.quantizationByteSize)}
                        <InfoTooltip>{getQuantizationByteSizeTooltipContent()}</InfoTooltip>
                      </Label>
                      <TextField
                        disabled={
                          isExistingPolicy(vectorEmbeddingPolicy) ||
                          !supportsQuantization(vectorEmbeddingPolicy.indexType) ||
                          !supportsQuantizationByteSize(vectorEmbeddingPolicy.quantizerType)
                        }
                        id={`vector-policy-quantizationByteSize-${index + 1}`}
                        styles={textFieldStyles}
                        value={String(vectorEmbeddingPolicy.quantizationByteSize || "")}
                        onChange={(event: React.ChangeEvent<HTMLInputElement>) =>
                          onQuantizationByteSizeChange(index, event)
                        }
                      />
                    </Stack>
                    <Stack style={{ marginLeft: "10px" }}>
                      <Label
                        disabled={
                          isExistingPolicy(vectorEmbeddingPolicy) || vectorEmbeddingPolicy.indexType !== "diskANN"
                        }
                        styles={labelStyles}
                      >
                        {t(Keys.controls.vectorEmbeddingPolicies.indexingSearchListSize)}
                      </Label>
                      <TextField
                        disabled={
                          isExistingPolicy(vectorEmbeddingPolicy) || vectorEmbeddingPolicy.indexType !== "diskANN"
                        }
                        id={`vector-policy-indexingSearchListSize-${index + 1}`}
                        styles={textFieldStyles}
                        value={String(vectorEmbeddingPolicy.indexingSearchListSize || "")}
                        onChange={(event: React.ChangeEvent<HTMLInputElement>) =>
                          onIndexingSearchListSizeChange(index, event)
                        }
                      />
                    </Stack>
                    <Stack style={{ marginLeft: "10px" }}>
                      <Label
                        disabled={
                          isExistingPolicy(vectorEmbeddingPolicy) || vectorEmbeddingPolicy.indexType !== "diskANN"
                        }
                        styles={labelStyles}
                      >
                        {t(Keys.controls.vectorEmbeddingPolicies.vectorIndexShardKey)}
                      </Label>
                      <TextField
                        disabled={
                          isExistingPolicy(vectorEmbeddingPolicy) || vectorEmbeddingPolicy.indexType !== "diskANN"
                        }
                        id={`vector-policy-vectorIndexShardKey-${index + 1}`}
                        styles={textFieldStyles}
                        value={String(vectorEmbeddingPolicy.vectorIndexShardKey?.[0] ?? "")}
                        onChange={(event: React.ChangeEvent<HTMLInputElement>) => onShardKeyChange(index, event)}
                      />
                    </Stack>
                  </Stack>
                )}
                {isIntegratedEmbeddingEnabled(targetAccountOverride) && (
                  <VectorEmbeddingSourceComponent
                    index={index}
                    vectorPath={vectorEmbeddingPolicy.path}
                    disabled={isExistingPolicy(vectorEmbeddingPolicy)}
                    endpointDisabled={
                      isExistingPolicy(vectorEmbeddingPolicy) &&
                      !vectorEmbeddingsBaseline.some(
                        (baseline) => baseline.path === vectorEmbeddingPolicy.path && !!baseline.embeddingSource,
                      )
                    }
                    initialEmbeddingSource={vectorEmbeddingPolicy.embeddingSource}
                    discardChanges={discardChanges}
                    onChange={(source, isValid) => onEmbeddingSourceChange(index, source, isValid)}
                  />
                )}
              </Stack>
            </Stack>
          </CollapsibleSectionComponent>
        ))}
      <DefaultButton
        id={`add-vector-policy`}
        data-test="VectorEmbedding/AddButton"
        styles={{ root: { maxWidth: 170, fontSize: 12 } }}
        onClick={onAdd}
      >
        {t(Keys.controls.vectorEmbeddingPolicies.addVectorEmbedding)}
      </DefaultButton>
    </Stack>
  );
};
