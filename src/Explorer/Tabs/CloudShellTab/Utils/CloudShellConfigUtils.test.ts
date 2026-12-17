import { ConfigContext } from "../../../../ConfigContext";
import { ARMError } from "../../../../Utils/arm/request";
import { CloudShellSettings, NetworkType, OsType, SessionType, ShellType } from "../Models/DataModels";
import {
  CONSOLE_REQUIRED_LOCATION_HEADER,
  DEFAULT_CONSOLE_API_VERSION,
  getCloudShellConfig,
  getConsoleApiVersion,
  getRequiredLocationFromSettingsError,
  getReusableSettingsLocation,
  USER_SETTINGS_NOT_FOUND_CODE,
} from "./CloudShellConfigUtils";

const mockConfigContext: Partial<ConfigContext> = {};
jest.mock("../../../../ConfigContext", () => ({
  get configContext() {
    return mockConfigContext;
  },
}));

const setConfig = (cloudShell: unknown, armAPIVersion?: string): void => {
  Object.keys(mockConfigContext).forEach((key) => delete mockConfigContext[key as keyof ConfigContext]);
  Object.assign(mockConfigContext, { cloudShell, armAPIVersion });
};

const locations = new Set(["regiona", "regionb"]);
const SUBSCRIPTION_ID = "00000000-0000-0000-0000-000000000000";

const compatibleSettings = (): CloudShellSettings => ({
  properties: {
    preferredOsType: OsType.Linux,
    preferredShellType: ShellType.Bash,
    preferredLocation: "Region B",
    networkType: NetworkType.Default,
    sessionType: SessionType.Ephemeral,
    userSubscription: SUBSCRIPTION_ID,
    vnetSettings: {},
  },
});

const settingsNotFound = (headers?: Record<string, string>): ARMError => {
  const error = new ARMError("not found");
  error.code = USER_SETTINGS_NOT_FOUND_CODE;
  error.responseHeaders = headers;
  return error;
};

describe("getCloudShellConfig", () => {
  it("returns undefined and the default console API version when not configured", () => {
    setConfig(undefined, "1999-01-01");
    expect(getCloudShellConfig()).toBeUndefined();
    expect(getConsoleApiVersion()).toBe(DEFAULT_CONSOLE_API_VERSION);
  });

  it("returns the configured version and normalized locations", () => {
    setConfig({ apiVersion: "2000-01-01-preview", supportedLocations: ["Region A", "REGIONB"] });
    const result = getCloudShellConfig();
    expect(result?.apiVersion).toBe("2000-01-01-preview");
    expect([...(result?.supportedLocations ?? [])]).toEqual(["regiona", "regionb"]);
    expect(getConsoleApiVersion()).toBe("2000-01-01-preview");
  });

  it("uses the default version with only a location allowlist", () => {
    setConfig({ supportedLocations: ["Region A"] });
    expect(getConsoleApiVersion()).toBe(DEFAULT_CONSOLE_API_VERSION);
    expect(getCloudShellConfig()?.supportedLocations).toEqual(new Set(["regiona"]));
  });

  it("uses the supplied version without requiring an allowlist", () => {
    setConfig({ apiVersion: "2000-01-01" });
    expect(getConsoleApiVersion()).toBe("2000-01-01");
    expect(getCloudShellConfig()?.supportedLocations).toBeUndefined();
  });

  it.each([
    ["null", null],
    ["an array", []],
    ["an empty apiVersion", { apiVersion: "" }],
    ["a null apiVersion", { apiVersion: null }],
    ["a malformed apiVersion", { apiVersion: "latest", supportedLocations: ["regiona"] }],
    ["null locations", { supportedLocations: null }],
    ["empty locations", { apiVersion: "2000-01-01", supportedLocations: [] }],
    ["a non-string location", { apiVersion: "2000-01-01", supportedLocations: [1] }],
    ["an invalid location", { apiVersion: "2000-01-01", supportedLocations: ["region-a"] }],
  ])("throws for %s", (_, value) => {
    setConfig(value);
    expect(() => getCloudShellConfig()).toThrow();
  });

  it("returns the configured version without warning during request configuration", () => {
    setConfig({ apiVersion: "2000-01-01", supportedLocations: ["regiona"] }, "1999-01-01");
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      expect(getConsoleApiVersion()).toBe("2000-01-01");
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("allows a matching ARM API version override", () => {
    setConfig({ apiVersion: "2000-01-01", supportedLocations: ["regiona"] }, "2000-01-01");
    expect(getCloudShellConfig()?.apiVersion).toBe("2000-01-01");
  });
});

describe("getReusableSettingsLocation", () => {
  it("returns the normalized saved location for a compatible profile", () => {
    expect(getReusableSettingsLocation(compatibleSettings(), locations, SUBSCRIPTION_ID.toUpperCase())).toBe("regionb");
  });

  it("explains the incompatible profile without asking the user to reset it", () => {
    const settings = compatibleSettings();
    settings.properties.sessionType = SessionType.Mounted;

    expect(() => getReusableSettingsLocation(settings, locations, SUBSCRIPTION_ID)).toThrow(
      "Existing Cloud Shell user settings are not compatible (mounted storage). They were not changed. Review your Cloud Shell user settings before trying again.",
    );
  });

  it.each([
    ["absent storage profile and vnet settings", {}],
    ["null storage profile and vnet settings", { storageProfile: null, vnetSettings: null }],
  ])("accepts %s", (_, overrides) => {
    const settings = compatibleSettings();
    delete (settings.properties as Partial<CloudShellSettings["properties"]>).vnetSettings;
    Object.assign(settings.properties, overrides);
    expect(getReusableSettingsLocation(settings, locations, SUBSCRIPTION_ID)).toBe("regionb");
  });

  it.each([
    ["missing properties", (): CloudShellSettings => ({}) as CloudShellSettings],
    ["Windows OS", (s: CloudShellSettings) => ({ properties: { ...s.properties, preferredOsType: OsType.Windows } })],
    [
      "PowerShell",
      (s: CloudShellSettings) => ({ properties: { ...s.properties, preferredShellType: ShellType.PowerShellCore } }),
    ],
    [
      "mounted session",
      (s: CloudShellSettings) => ({ properties: { ...s.properties, sessionType: SessionType.Mounted } }),
    ],
    [
      "storage profile",
      (s: CloudShellSettings) => ({ properties: { ...s.properties, storageProfile: { name: "x" } } }),
    ],
    ["empty storage profile", (s: CloudShellSettings) => ({ properties: { ...s.properties, storageProfile: {} } })],
    [
      "empty array storage profile",
      (s: CloudShellSettings) => ({ properties: { ...s.properties, storageProfile: [] as unknown as object } }),
    ],
    [
      "empty array vnet settings",
      (s: CloudShellSettings) => ({ properties: { ...s.properties, vnetSettings: [] as unknown as object } }),
    ],
    [
      "string vnet settings",
      (s: CloudShellSettings) => ({ properties: { ...s.properties, vnetSettings: "" as unknown as object } }),
    ],
    [
      "isolated network",
      (s: CloudShellSettings) => ({ properties: { ...s.properties, networkType: NetworkType.Isolated } }),
    ],
    ["vnet settings", (s: CloudShellSettings) => ({ properties: { ...s.properties, vnetSettings: { subnet: "x" } } })],
    ["other subscription", (s: CloudShellSettings) => ({ properties: { ...s.properties, userSubscription: "other" } })],
    [
      "unsupported location",
      (s: CloudShellSettings) => ({ properties: { ...s.properties, preferredLocation: "regionc" } }),
    ],
  ])("throws for %s", (_, mutate) => {
    expect(() => getReusableSettingsLocation(mutate(compatibleSettings()), locations, SUBSCRIPTION_ID)).toThrow(
      "not compatible",
    );
  });
});

describe("getRequiredLocationFromSettingsError", () => {
  it("returns the normalized hint for UserSettingsNotFound", () => {
    const error = settingsNotFound({ [CONSOLE_REQUIRED_LOCATION_HEADER]: " Region A " });
    expect(getRequiredLocationFromSettingsError(error, locations)).toBe("regiona");
  });

  it("rethrows other errors", () => {
    const error = new ARMError("forbidden");
    error.code = "AuthorizationFailed";
    expect(() => getRequiredLocationFromSettingsError(error, locations)).toThrow(error);
    const plain = new Error("network");
    expect(() => getRequiredLocationFromSettingsError(plain, locations)).toThrow(plain);
  });

  it("throws when the hint is absent", () => {
    expect(() => getRequiredLocationFromSettingsError(settingsNotFound(), locations)).toThrow("required location");
    expect(() =>
      getRequiredLocationFromSettingsError(
        settingsNotFound({ [`${CONSOLE_REQUIRED_LOCATION_HEADER}-code`]: "regiona" }),
        locations,
      ),
    ).toThrow("required location");
  });

  it("throws when the hint is not a supported location", () => {
    const error = settingsNotFound({ [CONSOLE_REQUIRED_LOCATION_HEADER]: "Region C" });
    expect(() => getRequiredLocationFromSettingsError(error, locations)).toThrow("not supported");
  });
});
