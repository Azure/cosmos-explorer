import { configContext, initializeConfiguration, updateConfigContext } from "./ConfigContext";

describe("ConfigContext cloudShell", () => {
  const originalFetch = window.fetch;

  afterEach(() => {
    window.fetch = originalFetch;
    delete (configContext as { cloudShell?: unknown }).cloudShell;
  });

  it("is unset by default", () => {
    expect(configContext.cloudShell).toBeUndefined();
  });

  it("is read from the deployed config.json", async () => {
    const cloudShell = { apiVersion: "2000-01-01", supportedLocations: ["regiona"] };
    window.fetch = jest.fn().mockResolvedValue({ status: 200, json: async () => ({ cloudShell }) });

    await initializeConfiguration();

    expect(configContext.cloudShell).toEqual(cloudShell);
  });

  it("is ignored by updateConfigContext", () => {
    updateConfigContext({ cloudShell: { apiVersion: "2000-01-01", supportedLocations: ["regiona"] } });

    expect(configContext.cloudShell).toBeUndefined();
  });
});
