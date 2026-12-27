import { configContext } from "ConfigContext";
import { userContext } from "UserContext";
import { armRequest } from "./request";

export type IngestionModeRequestedState = "Enable" | "Disable";

export interface ContainerIngestionMode {
  requestedState: IngestionModeRequestedState;
  status: "Active" | "CoolingDown" | "Inactive";
  activePeriodExpiresAt?: string;
}

interface IngestionModeResponse {
  properties?: {
    provisioningState: string;
    resource?: ContainerIngestionMode;
  };
}

export async function requestContainerIngestionMode(
  databaseId: string,
  containerId: string,
  requestedState?: IngestionModeRequestedState,
  signal?: AbortSignal,
): Promise<ContainerIngestionMode> {
  const { subscriptionId, resourceGroup, databaseAccount } = userContext;
  if (!subscriptionId || !resourceGroup || !databaseAccount?.name) {
    throw new Error("Missing ARM resource identifiers for container ingestion mode");
  }

  const [subscription, group, account, database, container] = [
    subscriptionId,
    resourceGroup,
    databaseAccount.name,
    databaseId,
    containerId,
  ].map(encodeURIComponent);
  const path =
    `/subscriptions/${subscription}/resourceGroups/${group}/providers/Microsoft.DocumentDB/databaseAccounts/${account}` +
    `/sqlDatabases/${database}/containers/${container}/ingestionModeSettings/default`;

  const request = (method: "GET" | "PUT") =>
    armRequest<IngestionModeResponse>({
      host: configContext.ARM_ENDPOINT,
      path,
      apiVersion: "2026-09-01-preview",
      ignoreApiVersionOverride: true,
      method,
      body: method === "PUT" ? { properties: { resource: { requestedState } } } : undefined,
      signal,
    });

  if (requestedState) {
    await request("PUT");
  }
  // The PUT is long-running; always read the settings afterwards to get the current status and expiration.
  const response = await request("GET");
  if (response?.properties?.provisioningState !== "Succeeded" || !response.properties.resource) {
    throw new Error("ARM did not return completed container ingestion mode settings");
  }
  return response.properties.resource;
}
