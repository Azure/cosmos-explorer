import { Terminal } from "xterm";
import { TerminalKind } from "../../../Contracts/ViewModels";
import { Action, ActionModifiers } from "../../../Shared/Telemetry/TelemetryConstants";
import * as TelemetryProcessor from "../../../Shared/Telemetry/TelemetryProcessor";
import { ARMError } from "../../../Utils/arm/request";
import { registerTerminalResizeHandler, startCloudShellTerminal } from "./CloudShellTerminalCore";
import {
  connectTerminal,
  getUserSettings,
  provisionConsole,
  putEphemeralUserSettings,
  resizeTerminal,
  verifyCloudShellProviderRegistration,
} from "./Data/CloudShellClient";
import { askConfirmation, wait } from "./Utils/CommonUtils";
import * as RegionUtils from "./Utils/RegionUtils";

// Mock the CloudShell client so we can assert on backend resize calls without any network access.
jest.mock("./Data/CloudShellClient");
jest.mock("./Utils/CommonUtils");
jest.mock("../../../Shared/Telemetry/TelemetryProcessor");

const mockConfigContext: { cloudShell?: unknown; armAPIVersion?: string } = {};
jest.mock("../../../ConfigContext", () => ({
  get configContext() {
    return mockConfigContext;
  },
}));

const SUBSCRIPTION_ID = "00000000-0000-0000-0000-000000000000";
jest.mock("../../../UserContext", () => ({
  userContext: {
    subscriptionId: "00000000-0000-0000-0000-000000000000",
    databaseAccount: { location: "East US" },
  },
}));

const mockResizeTerminal = resizeTerminal as jest.Mock;

const CONSOLE_URI = "https://shell.azure.com/console123";
const TERMINAL_ID = "terminal-id";
const DEBOUNCE_MS = 300;

type ResizeListener = (size: { cols: number; rows: number }) => void;

interface MockTerminal {
  cols: number;
  rows: number;
  onResize: (listener: ResizeListener) => void;
  emitResize: (size: { cols: number; rows: number }) => void;
}

const createMockTerminal = (cols: number, rows: number): MockTerminal => {
  let listener: ResizeListener | undefined;
  return {
    cols,
    rows,
    onResize: (cb: ResizeListener) => {
      listener = cb;
    },
    emitResize: (size: { cols: number; rows: number }) => listener?.(size),
  };
};

const registerHandler = (terminal: MockTerminal): void =>
  registerTerminalResizeHandler(terminal as unknown as Terminal, CONSOLE_URI, TERMINAL_ID);

describe("registerTerminalResizeHandler", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockResizeTerminal.mockReset();
    mockResizeTerminal.mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it("does not notify the backend when the dimensions are unchanged", () => {
    const terminal = createMockTerminal(80, 24);
    registerHandler(terminal);

    terminal.emitResize({ cols: 80, rows: 24 });
    jest.advanceTimersByTime(DEBOUNCE_MS);

    expect(mockResizeTerminal).not.toHaveBeenCalled();
  });

  it("notifies the backend with the new dimensions after the debounce interval", () => {
    const terminal = createMockTerminal(80, 24);
    registerHandler(terminal);

    terminal.emitResize({ cols: 120, rows: 40 });
    // Nothing should be sent until the debounce interval elapses.
    expect(mockResizeTerminal).not.toHaveBeenCalled();

    jest.advanceTimersByTime(DEBOUNCE_MS);

    expect(mockResizeTerminal).toHaveBeenCalledTimes(1);
    expect(mockResizeTerminal).toHaveBeenCalledWith(CONSOLE_URI, TERMINAL_ID, { cols: 120, rows: 40 });
  });

  it("debounces rapid resizes into a single call with the latest dimensions", () => {
    const terminal = createMockTerminal(80, 24);
    registerHandler(terminal);

    terminal.emitResize({ cols: 100, rows: 30 });
    terminal.emitResize({ cols: 110, rows: 35 });
    terminal.emitResize({ cols: 120, rows: 40 });

    jest.advanceTimersByTime(DEBOUNCE_MS);

    expect(mockResizeTerminal).toHaveBeenCalledTimes(1);
    expect(mockResizeTerminal).toHaveBeenCalledWith(CONSOLE_URI, TERMINAL_ID, { cols: 120, rows: 40 });
  });

  it("sends a separate call for each resize that is spaced beyond the debounce interval", () => {
    const terminal = createMockTerminal(80, 24);
    registerHandler(terminal);

    terminal.emitResize({ cols: 100, rows: 30 });
    jest.advanceTimersByTime(DEBOUNCE_MS);

    terminal.emitResize({ cols: 120, rows: 40 });
    jest.advanceTimersByTime(DEBOUNCE_MS);

    expect(mockResizeTerminal).toHaveBeenCalledTimes(2);
    expect(mockResizeTerminal).toHaveBeenNthCalledWith(1, CONSOLE_URI, TERMINAL_ID, { cols: 100, rows: 30 });
    expect(mockResizeTerminal).toHaveBeenNthCalledWith(2, CONSOLE_URI, TERMINAL_ID, { cols: 120, rows: 40 });
  });

  it("swallows backend resize errors and logs a warning", async () => {
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    mockResizeTerminal.mockRejectedValueOnce(new Error("boom"));
    const terminal = createMockTerminal(80, 24);
    registerHandler(terminal);

    terminal.emitResize({ cols: 120, rows: 40 });
    jest.advanceTimersByTime(DEBOUNCE_MS);
    // Flush the microtask queue so the rejected promise's .catch handler runs.
    await Promise.resolve();

    expect(mockResizeTerminal).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith("CloudShell: failed to resize backend terminal", expect.any(Error));

    warnSpy.mockRestore();
  });
});

describe("startCloudShellTerminal placement", () => {
  const CONFIG = { apiVersion: "2000-01-01", supportedLocations: ["Region A", "regionb"] };
  const mockGetUserSettings = getUserSettings as jest.Mock;
  const mockPutSettings = putEphemeralUserSettings as jest.Mock;
  const mockProvisionConsole = provisionConsole as jest.Mock;

  const createTerminal = () => ({ writeln: jest.fn(), rows: 24, cols: 80 });
  const output = (terminal: ReturnType<typeof createTerminal>): string =>
    terminal.writeln.mock.calls.map(([line]) => line).join("\n");
  const start = (terminal: ReturnType<typeof createTerminal>) =>
    startCloudShellTerminal(terminal as unknown as Terminal, TerminalKind.Mongo);

  const compatibleSettings = {
    properties: {
      preferredOsType: "linux",
      preferredShellType: "bash",
      preferredLocation: "Region B",
      networkType: "Default",
      sessionType: "Ephemeral",
      userSubscription: SUBSCRIPTION_ID,
      vnetSettings: {},
    },
  };

  const settingsNotFound = (hint?: string): ARMError => {
    const error = new ARMError("not found");
    error.code = "UserSettingsNotFound";
    error.responseHeaders = hint ? { "x-ms-console-required-location": hint } : {};
    return error;
  };

  beforeEach(() => {
    jest.resetAllMocks();
    mockConfigContext.cloudShell = CONFIG;
    delete mockConfigContext.armAPIVersion;
    (askConfirmation as jest.Mock).mockResolvedValue(true);
    (verifyCloudShellProviderRegistration as jest.Mock).mockResolvedValue({ registrationState: "Registered" });
    mockProvisionConsole.mockResolvedValue({
      properties: { provisioningState: "Succeeded", uri: "https://console.example" },
    });
    // Stop after provisioning; connection behavior is out of scope here.
    (connectTerminal as jest.Mock).mockRejectedValue(new Error("stop"));
  });

  afterAll(() => {
    delete mockConfigContext.cloudShell;
  });

  it("reuses compatible saved settings without writing settings", async () => {
    mockGetUserSettings.mockResolvedValue(compatibleSettings);
    const terminal = createTerminal();

    await start(terminal);

    expect(mockPutSettings).not.toHaveBeenCalled();
    expect(mockProvisionConsole).toHaveBeenCalledWith("regionb");
    expect(output(terminal)).toContain("Cloud Shell region: regionb");
    expect(TelemetryProcessor.traceFailure).toHaveBeenCalledWith(
      Action.CloudShellTerminalSession,
      expect.objectContaining({ region: "regionb", error: "stop" }),
      undefined,
    );
  });

  it("uses the service-required location for new users with only an allowlist", async () => {
    mockConfigContext.cloudShell = { supportedLocations: CONFIG.supportedLocations };
    mockGetUserSettings.mockRejectedValue(settingsNotFound("Region A"));

    await start(createTerminal());

    expect(mockPutSettings).toHaveBeenCalledWith(SUBSCRIPTION_ID, "regiona");
    expect(mockProvisionConsole).toHaveBeenCalledWith("regiona");
  });

  it.each([
    [
      "incompatible saved settings",
      () =>
        mockGetUserSettings.mockResolvedValue({
          properties: { ...compatibleSettings.properties, sessionType: "Mounted" },
        }),
    ],
    [
      "an empty saved storage profile",
      () =>
        mockGetUserSettings.mockResolvedValue({
          properties: { ...compatibleSettings.properties, storageProfile: {} },
        }),
    ],
    ["a missing location hint", () => mockGetUserSettings.mockRejectedValue(settingsNotFound())],
    ["an unsupported location hint", () => mockGetUserSettings.mockRejectedValue(settingsNotFound("Region C"))],
    ["another settings error", () => mockGetUserSettings.mockRejectedValue(new Error("forbidden"))],
  ])("stops before writing on %s", async (_, arrange) => {
    arrange();
    const terminal = createTerminal();

    expect(await start(terminal)).toBeNull();

    expect(mockPutSettings).not.toHaveBeenCalled();
    expect(mockProvisionConsole).not.toHaveBeenCalled();
    expect(output(terminal)).toContain("Failed with error");
    expect(output(terminal)).not.toContain("Cloud Shell region:");
    expect(jest.mocked(TelemetryProcessor.traceFailure).mock.calls[0][1]).not.toHaveProperty("region");
    expect(jest.mocked(TelemetryProcessor.trace).mock.calls[0][2]).not.toHaveProperty("region");
  });

  it("does not compute a legacy region when service placement fails", async () => {
    const normalizeRegion = jest.spyOn(RegionUtils, "getNormalizedRegion");
    try {
      mockGetUserSettings.mockRejectedValue(settingsNotFound());

      expect(await start(createTerminal())).toBeNull();
      expect(normalizeRegion).not.toHaveBeenCalled();
    } finally {
      normalizeRegion.mockRestore();
    }
  });

  it("warns once per startup even when provisioning polls, and warns again on the next start", async () => {
    mockConfigContext.armAPIVersion = "1999-01-01";
    mockGetUserSettings.mockRejectedValue(settingsNotFound("Region A"));
    jest.mocked(wait).mockResolvedValue(undefined);
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      for (const startup of [1, 2]) {
        mockProvisionConsole.mockResolvedValueOnce({ properties: { provisioningState: "Provisioning" } });
        await start(createTerminal());

        expect(mockProvisionConsole).toHaveBeenCalledTimes(startup * 2);
        expect(warn).toHaveBeenCalledTimes(startup);
        expect(warn).toHaveBeenLastCalledWith(expect.stringMatching(/2000-01-01.*1999-01-01/));
      }
    } finally {
      warn.mockRestore();
    }
  });

  it("does not warn when the global API version matches the configured version", async () => {
    mockConfigContext.armAPIVersion = CONFIG.apiVersion;
    mockGetUserSettings.mockResolvedValue(compatibleSettings);
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await start(createTerminal());
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("does not get settings or request anything when the configuration is invalid", async () => {
    mockConfigContext.cloudShell = { apiVersion: "2000-01-01", supportedLocations: [] };

    expect(await start(createTerminal())).toBeNull();

    expect(verifyCloudShellProviderRegistration).not.toHaveBeenCalled();
    expect(mockGetUserSettings).not.toHaveBeenCalled();
  });

  it.each([undefined, {}, { apiVersion: CONFIG.apiVersion }])("keeps legacy placement for %j", async (config) => {
    mockConfigContext.cloudShell = config;

    await start(createTerminal());

    expect(mockGetUserSettings).not.toHaveBeenCalled();
    expect(mockPutSettings).toHaveBeenCalledWith(SUBSCRIPTION_ID, "westus");
    expect(mockProvisionConsole).toHaveBeenCalledWith("westus");
    expect(TelemetryProcessor.trace).toHaveBeenCalledWith(
      Action.CloudShellUserConsent,
      ActionModifiers.Success,
      expect.objectContaining({ region: "westus" }),
      undefined,
    );
  });
});
