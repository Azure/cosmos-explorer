import { ResourceKey, t } from "Localization/t";
import { configContext } from "../../../../ConfigContext";
import { ARMError } from "../../../../Utils/arm/request";
import { CloudShellSettings, NetworkType, OsType, SessionType, ShellType } from "../Models/DataModels";
import { normalizeLocation } from "./RegionUtils";

export const DEFAULT_CONSOLE_API_VERSION = "2025-09-01-preview";
export const CONSOLE_REQUIRED_LOCATION_HEADER = "x-ms-console-required-location";
export const USER_SETTINGS_NOT_FOUND_CODE = "UserSettingsNotFound";

const API_VERSION_PATTERN = /^\d{4}-\d{2}-\d{2}(-[A-Za-z0-9]+)?$/;
const LOCATION_PATTERN = /^[a-z0-9]+$/;

export interface ResolvedCloudShellConfig {
  apiVersion: string;
  supportedLocations?: ReadonlySet<string>;
}

export interface CloudShellPlacement {
  location: string;
  // True when no saved settings exist and new ephemeral settings must be written.
  isNewUser: boolean;
}

/**
 * Returns the validated Cloud Shell configuration, or undefined when none is configured.
 * An omitted version uses the console default. Only a supplied allowlist enables service-based placement.
 */
export const getCloudShellConfig = (): ResolvedCloudShellConfig | undefined => {
  const raw: unknown = configContext.cloudShell;
  if (raw === undefined) {
    return undefined;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(t("cloudShell.configInvalid"));
  }

  const { apiVersion = DEFAULT_CONSOLE_API_VERSION, supportedLocations } = raw as Record<string, unknown>;
  if (typeof apiVersion !== "string" || !API_VERSION_PATTERN.test(apiVersion)) {
    throw new Error(t("cloudShell.apiVersionInvalid"));
  }

  if (supportedLocations === undefined) {
    return { apiVersion };
  }
  if (!Array.isArray(supportedLocations) || supportedLocations.length === 0) {
    throw new Error(t("cloudShell.locationsMissing"));
  }

  const locations = new Set<string>();
  for (const location of supportedLocations) {
    const normalized = typeof location === "string" ? normalizeLocation(location) : "";
    if (!LOCATION_PATTERN.test(normalized)) {
      throw new Error(t("cloudShell.locationInvalid"));
    }
    locations.add(normalized);
  }

  return { apiVersion, supportedLocations: locations };
};

/**
 * API version for the tenant-level Microsoft.Portal Cloud Shell operations.
 */
export const getConsoleApiVersion = (): string => getCloudShellConfig()?.apiVersion ?? DEFAULT_CONSOLE_API_VERSION;

const equalsIgnoreCase = (value: unknown, expected: string): boolean =>
  typeof value === "string" && value.toLowerCase() === expected.toLowerCase();

const isAbsent = (value: unknown): boolean => value === undefined || value === null;

const isAbsentOrEmptyObject = (value: unknown): boolean =>
  isAbsent(value) || (typeof value === "object" && !Array.isArray(value) && Object.keys(value as object).length === 0);

/**
 * Returns the saved location if the saved settings are a compatible Linux/Bash ephemeral profile on the default
 * network with no mounted storage, for the given subscription and an allowed location. Throws otherwise.
 */
export const getReusableSettingsLocation = (
  settings: CloudShellSettings,
  supportedLocations: ReadonlySet<string>,
  subscriptionId: string,
): string => {
  const properties = settings?.properties;
  const incompatible = (reason: Extract<ResourceKey, `cloudShell.profileReasons.${string}`>): Error =>
    new Error(t("cloudShell.settingsIncompatible", { reason: t(reason) }));

  if (!properties || typeof properties !== "object") {
    throw incompatible("cloudShell.profileReasons.unreadable");
  }
  if (!equalsIgnoreCase(properties.preferredOsType, OsType.Linux)) {
    throw incompatible("cloudShell.profileReasons.os");
  }
  if (!equalsIgnoreCase(properties.preferredShellType, ShellType.Bash)) {
    throw incompatible("cloudShell.profileReasons.shell");
  }
  if (!equalsIgnoreCase(properties.sessionType, SessionType.Ephemeral) || !isAbsent(properties.storageProfile)) {
    throw incompatible("cloudShell.profileReasons.storage");
  }
  if (
    !equalsIgnoreCase(properties.networkType, NetworkType.Default) ||
    !isAbsentOrEmptyObject(properties.vnetSettings)
  ) {
    throw incompatible("cloudShell.profileReasons.network");
  }
  if (!subscriptionId || !equalsIgnoreCase(properties.userSubscription, subscriptionId)) {
    throw incompatible("cloudShell.profileReasons.subscription");
  }

  const location =
    typeof properties.preferredLocation === "string" ? normalizeLocation(properties.preferredLocation) : "";
  if (!supportedLocations.has(location)) {
    throw incompatible("cloudShell.profileReasons.location");
  }
  return location;
};

/**
 * For a user settings GET failure, returns the service-required location when the error is UserSettingsNotFound.
 * Rethrows any other error and throws when the location hint is absent, unreadable or not allowed.
 */
export const getRequiredLocationFromSettingsError = (
  error: unknown,
  supportedLocations: ReadonlySet<string>,
): string => {
  if (!(error instanceof ARMError) || error.code !== USER_SETTINGS_NOT_FOUND_CODE) {
    throw error;
  }

  const hint = error.responseHeaders?.[CONSOLE_REQUIRED_LOCATION_HEADER];
  if (!hint) {
    throw new Error(t("cloudShell.requiredLocationMissing"));
  }

  const location = normalizeLocation(hint);
  if (!supportedLocations.has(location)) {
    throw new Error(t("cloudShell.requiredLocationUnsupported", { location: hint }));
  }
  return location;
};
