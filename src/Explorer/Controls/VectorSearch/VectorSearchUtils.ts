import { IDropdownOption } from "@fluentui/react";
import { VectorEmbeddingSource, VectorIndex } from "Contracts/DataModels";

const dataTypes = ["float32", "uint8", "int8", "float16"];
const embeddingSourceDataTypes = ["float32", "float16"];
const distanceFunctions = ["euclidean", "cosine", "dotproduct"];
const indexTypes = ["none", "flat", "diskANN", "quantizedFlat"];
const authTypes: VectorEmbeddingSource["authType"][] = ["Entra"];

export const getDataTypeOptions = (hasEmbeddingSource = false): IDropdownOption[] =>
  createDropdownOptionsFromLiterals(hasEmbeddingSource ? embeddingSourceDataTypes : dataTypes);
export const getDistanceFunctionOptions = (): IDropdownOption[] => createDropdownOptionsFromLiterals(distanceFunctions);
export const getIndexTypeOptions = (): IDropdownOption[] => createDropdownOptionsFromLiterals(indexTypes);
export const getAuthTypeOptions = (): IDropdownOption[] => createDropdownOptionsFromLiterals(authTypes);
export const getQuantizerTypeOptions = (): IDropdownOption[] => [
  { key: "spherical", text: "Spherical" },
  { key: "product", text: "Product" },
];

export const supportsQuantization = (indexType: VectorIndex["type"] | "none" | undefined): boolean =>
  indexType === "quantizedFlat" || indexType === "diskANN";

export const supportsQuantizationByteSize = (quantizerType: VectorIndex["quantizerType"] | undefined): boolean =>
  quantizerType === "product";

export const parseSourcePaths = (raw: string): string[] => {
  if (!raw) {
    return [];
  }
  return raw
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
};

export const isValidFoundryEndpoint = (value: string): boolean => {
  try {
    const url = new URL(value);
    const allowedHostSuffixes = [
      ".openai.azure.com",
      ".openai.azure.us",
      ".openai.azure.cn",
      ".services.ai.azure.com",
      ".cognitiveservices.azure.com",
    ];
    return url.protocol === "https:" && allowedHostSuffixes.some((suffix) => url.hostname.endsWith(suffix));
  } catch {
    return false;
  }
};

function createDropdownOptionsFromLiterals<T extends string>(literals: T[]): IDropdownOption[] {
  return literals.map((value) => ({
    key: value,
    text: value,
  }));
}
