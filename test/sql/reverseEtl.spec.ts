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
  await explorer.getByRole("menuitem", { name: "Reverse ETL API checks", exact: true }).click();

  const pane = explorer.getByRole("dialog", { name: "Reverse ETL API checks", exact: true });
  const heading = pane.getByRole("heading", { name: "Reverse ETL API checks", exact: true });
  await expect(heading).toBeVisible();
  await expect(pane.getByText(`Destination: ${databaseId} / ${containerId}`)).toBeVisible();
  const listWorkspaces = pane.getByRole("button", { name: "List workspaces", exact: true });
  await listWorkspaces.click();
  // This mock host deliberately supplies no Entra identity. No real consent or cloud access is required.
  await expect(pane.getByRole("alert")).toContainText("could not be identified");
  await expect(listWorkspaces).toBeEnabled();
  await pane.getByRole("button", { name: "Close", exact: true }).click();
  await expect(heading).toBeHidden();
  await expect(containerNode).toBeFocused();
});

test("does not show Reverse ETL without the feature flag", async ({ page }) => {
  const { explorer, containerNode } = await openExplorer(page, false);
  await containerNode.click({ button: "right" });
  await expect(explorer.getByRole("menu").getByRole("menuitem", { name: "New SQL Query", exact: true })).toBeVisible();
  await expect(explorer.getByRole("menuitem", { name: "Reverse ETL API checks", exact: true })).toHaveCount(0);
  await expect(explorer.getByRole("menuitem", { name: "Copy data from Fabric OneLake", exact: true })).toHaveCount(0);
});

test("selects a workspace from the dropdown inside the side panel, using the MSIT environment", async ({ page }) => {
  const { explorer, containerNode } = await openExplorer(page, true);
  // The dev server builds in development mode, which offers the test-token field; the token is a dummy.
  const base64Url = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const claims = { aud: "https://api.fabric.microsoft.com", exp: Math.floor(Date.now() / 1000) + 3600 };
  const fakeToken = `${base64Url({ alg: "none" })}.${base64Url(claims)}.signature`;
  await page.route("https://msitapi.fabric.microsoft.com/v1/workspaces", (route) =>
    route.fulfill({
      headers: { "Access-Control-Allow-Origin": "*" },
      json: {
        value: [
          { id: "11111111-1111-1111-1111-111111111111", displayName: "Analytics" },
          { id: "22222222-2222-2222-2222-222222222222", displayName: "Finance" },
        ],
      },
    }),
  );

  await containerNode.hover();
  await containerNode.getByRole("button", { name: "More options", exact: true }).click();
  await explorer.getByRole("menuitem", { name: "Reverse ETL API checks", exact: true }).click();
  const pane = explorer.getByRole("dialog", { name: "Reverse ETL API checks", exact: true });
  await expect(pane.getByRole("radio", { name: /MSIT/ })).toBeChecked();
  await pane.getByLabel("Fabric API token").fill(fakeToken);
  await pane.getByRole("button", { name: "Use token" }).first().click();

  await pane.getByRole("button", { name: "List workspaces", exact: true }).click();
  await expect(pane.getByText("2 workspaces")).toBeVisible();
  const workspace = pane.getByRole("combobox", { name: "Workspace" });
  await workspace.click();
  await explorer.getByRole("option", { name: "Finance" }).click();
  await expect(workspace).toHaveText("Finance");
  await expect(pane.getByRole("button", { name: "List items", exact: true })).toBeEnabled();
  await expect(pane.getByRole("heading", { name: "Reverse ETL API checks", exact: true })).toBeVisible();
});
