import { extractFeatures, hasFlag } from "./extractFeatures";

describe("extractFeatures", () => {
  it("enables Cosmos DB Shell by default", () => {
    expect(extractFeatures(new URLSearchParams()).enableCosmosDBShell).toBe(true);
  });

  it.each(["feature.enableCosmosDBShell", "enableCosmosDBShell"])(
    "respects explicit Cosmos DB Shell overrides via %s",
    (key) => {
      expect(extractFeatures(new URLSearchParams({ [key]: "false" })).enableCosmosDBShell).toBe(false);
      expect(extractFeatures(new URLSearchParams({ [key]: "true" })).enableCosmosDBShell).toBe(true);
    },
  );

  it("hides stopword customization by default and enables it only with the feature flag", () => {
    expect(extractFeatures(new URLSearchParams()).enableStopwordCustomization).toBe(false);
    expect(
      extractFeatures(new URLSearchParams({ "feature.enableStopwordCustomization": "true" }))
        .enableStopwordCustomization,
    ).toBe(true);
  });

  it("correctly detects feature flags in a case insensitive manner", () => {
    const url = "https://localhost:10001/12345/notebook";
    const token = "super secret";
    const notebooksEnabled = false;
    const params = new URLSearchParams({
      platform: "Hosted",
      "feature.NOTEBOOKSERVERURL": url,
      "feature.NoTeBooKServerToken": token,
      "feature.NotAFeature": "nope",
      "feature.ENABLEnotebooks": notebooksEnabled.toString(),
    });

    const features = extractFeatures(params);
    expect(features.notebookServerUrl).toBe(url);
    expect(features.notebookServerToken).toBe(token);
    expect(features.enableNotebooks).toBe(notebooksEnabled);
  });
});

describe("hasFlag", () => {
  it("correctly determines if value has flag", () => {
    const desiredFlag = "readDocument";

    const singleFlagValue = "readDocument";
    const multipleFlagValues = "readDocument|createDocument";
    const differentFlagValue = "createDocument";

    expect(hasFlag(singleFlagValue, desiredFlag)).toBe(true);
    expect(hasFlag(multipleFlagValues, desiredFlag)).toBe(true);
    expect(hasFlag(differentFlagValue, desiredFlag)).toBe(false);
    expect(hasFlag(multipleFlagValues, undefined as unknown as string)).toBe(false);
    expect(hasFlag(undefined as unknown as string, desiredFlag)).toBe(false);
    expect(hasFlag(undefined as unknown as string, undefined as unknown as string)).toBe(false);
  });
});
