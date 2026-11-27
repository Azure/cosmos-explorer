import { expect, Page, test } from "@playwright/test";

const origin = "https://127.0.0.1:1234";
const databaseId = "reverse-etl-database";
const containerId = "reverse-etl-container";
const accountId = "/subscriptions/test/resourceGroups/test/providers/Microsoft.DocumentDB/databaseAccounts/reverse-etl";
const database = { id: databaseId, _rid: "database", _self: "dbs/database/", _etag: "etag", _ts: 1 };
const container = {
  id: containerId,
  _rid: "container",
  _self: "dbs/database/colls/container/",
  _etag: "etag",
  _ts: 1,
  partitionKey: { paths: ["/id"], kind: "Hash" },
  indexingPolicy: {
    automatic: true,
    indexingMode: "consistent",
    includedPaths: [{ path: "/*" }],
    excludedPaths: [{ path: '/"_etag"/?' }],
  },
};

const openExplorer = async (page: Page, enabled: boolean) => {
  await page.route("**/*", async (route) => {
    if (new URL(route.request().url()).origin === origin) {
      await route.continue();
    } else {
      await route.abort();
    }
  });
  await page.route("https://management.azure.com/**", async (route) => {
    const path = new URL(route.request().url()).pathname.toLowerCase();
    if (path.endsWith("/listkeys")) {
      await route.fulfill({ json: { primaryMasterKey: "dGVzdC1vbmx5LWtleQ==" } });
    } else if (path.endsWith("/sqldatabases")) {
      await route.fulfill({ json: { value: [{ properties: { resource: database } }] } });
    } else if (path.endsWith("/containers")) {
      await route.fulfill({ json: { value: [{ properties: { resource: container } }] } });
    } else {
      await route.fulfill({ json: { value: [] } });
    }
  });
  await page.route(`${origin}/reverse-etl-test`, async (route) => {
    const capabilities: { name: string }[] = [];
    const locations = [{ locationName: "East US", documentEndpoint: "https://reverse-etl.documents.azure.com/" }];
    const inputs = {
      databaseAccount: {
        id: accountId,
        name: "reverse-etl",
        kind: "GlobalDocumentDB",
        location: "East US",
        properties: {
          documentEndpoint: "https://reverse-etl.documents.azure.com/",
          capabilities,
          readLocations: locations,
          writeLocations: locations,
          enableFreeTier: false,
        },
      },
      subscriptionId: "test",
      resourceGroup: "test",
      serverId: "prod",
      authorizationToken: "Bearer portal-test-token",
      hasWriteAccess: true,
      features: {},
    };
    await route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><title>Reverse ETL test</title></head><body style="margin: 0">
        <script>
          window.addEventListener("message", (event) => {
            const frame = document.querySelector("iframe");
            if (event.origin === location.origin && event.source === frame.contentWindow &&
                event.data?.signature === "pcIframe" && event.data?.kind === "ready") {
              frame.contentWindow.postMessage(
                { signature: "pcIframe", data: { inputs: ${JSON.stringify(inputs)} } }, location.origin);
            }
          });
        </script>
        <iframe title="Data Explorer"
          src="/explorer.html?platform=Portal&disablePortalInitCache&feature.enableReverseEtl=${enabled}"
          style="width: 100%; height: 100vh; border: 0; display: block"></iframe>
        </body></html>`,
    });
  });
  await page.goto(`${origin}/reverse-etl-test`);
  const explorer = page.frameLocator('iframe[title="Data Explorer"]');
  await explorer.getByRole("treeitem", { name: databaseId, exact: true }).press("ArrowRight");
  const containerNode = explorer
    .getByRole("treeitem")
    .filter({ has: explorer.getByText(containerId, { exact: true }) })
    .last();
  await expect(containerNode).toBeVisible();
  return { explorer, containerNode };
};

test("opens, fetches, and closes Reverse ETL from the container menu", async ({ page }) => {
  const { explorer, containerNode } = await openExplorer(page, true);
  await containerNode.hover();
  const menuButton = containerNode.getByRole("button", { name: "More options", exact: true });
  await menuButton.click();
  await explorer.getByRole("menuitem", { name: "Reverse ETL", exact: true }).click();

  const pane = explorer.getByRole("dialog", { name: "Reverse ETL", exact: true });
  const heading = pane.getByRole("heading", { name: "Reverse ETL", exact: true });
  await expect(heading).toBeVisible();
  await expect(pane.getByText(`Source: ${databaseId} / ${containerId}`)).toBeVisible();
  const fetchButton = pane.getByRole("button", { name: "Fetch Fabric workspaces" });
  await fetchButton.click();
  // This mock host deliberately supplies no Entra identity. No real consent or cloud access is required.
  await expect(pane.getByRole("alert")).toContainText("could not be identified");
  await expect(fetchButton).toBeEnabled();
  await pane.getByRole("button", { name: "Close", exact: true }).click();
  await expect(heading).toBeHidden();
  await expect(containerNode).toBeFocused();
});

test("does not show Reverse ETL without the feature flag", async ({ page }) => {
  const { explorer, containerNode } = await openExplorer(page, false);
  await containerNode.click({ button: "right" });
  await expect(explorer.getByRole("menu").getByRole("menuitem", { name: "New SQL Query", exact: true })).toBeVisible();
  await expect(explorer.getByRole("menuitem", { name: "Reverse ETL", exact: true })).toHaveCount(0);
});
