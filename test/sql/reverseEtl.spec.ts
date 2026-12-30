import { expect, Page, test } from "@playwright/test";

const origin = "https://127.0.0.1:1234";
const databaseId = "reverse-etl-database";
const containerId = "reverse-etl-container";
const newContainerId = "new-copy-destination";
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

const openExplorer = async (page: Page, enabled: boolean, extraContainers = 0) => {
  const containers = [
    container,
    ...Array.from({ length: extraContainers }, (_, index) => ({
      ...container,
      id: `test-container-${index}`,
      _rid: `rid-${index}`,
      _self: `dbs/database/colls/rid-${index}/`,
    })),
  ];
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
      await route.fulfill({ json: { value: containers.map((resource) => ({ properties: { resource } })) } });
    } else if (path.endsWith(`/containers/${newContainerId}`) && route.request().method() === "PUT") {
      const resource = {
        ...container,
        id: newContainerId,
        _rid: "new-container",
        _self: "dbs/database/colls/new-container/",
      };
      containers.push(resource);
      await route.fulfill({ json: { properties: { resource } } });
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

test("shows only the production Reverse ETL entry when the feature is enabled", async ({ page }) => {
  const { explorer, containerNode } = await openExplorer(page, true);
  await containerNode.hover();
  const menuButton = containerNode.getByRole("button", { name: "More options", exact: true });
  await menuButton.click();
  await expect(explorer.getByRole("menuitem", { name: "Copy data from Fabric OneLake", exact: true })).toBeVisible();
  await expect(explorer.getByRole("menuitem", { name: "Reverse ETL API checks", exact: true })).toHaveCount(0);
});

test("does not show Reverse ETL without the feature flag", async ({ page }) => {
  const { explorer, containerNode } = await openExplorer(page, false);
  await containerNode.click({ button: "right" });
  await expect(explorer.getByRole("menu").getByRole("menuitem", { name: "New SQL Query", exact: true })).toBeVisible();
  await expect(explorer.getByRole("menuitem", { name: "Copy data from Fabric OneLake", exact: true })).toHaveCount(0);
});

test("creates a destination container from Home and opens its copy job wizard", async ({ page }) => {
  const { explorer } = await openExplorer(page, true, 60);
  await explorer.getByRole("button", { name: /Copy data from Fabric OneLake/ }).click();
  const picker = explorer.getByRole("dialog", { name: "Open OneLake copy jobs" });
  await expect(picker).toHaveCSS("padding", "32px");
  await expect(picker.locator("label").filter({ hasText: /^Database$/ })).toHaveCSS("padding-left", "0px");
  await expect(picker.locator("label").filter({ hasText: /^Container$/ })).toHaveCSS("padding-left", "0px");
  const list = picker.getByRole("listbox", { name: "Container", exact: true });
  await expect(list.getByRole("option")).toHaveCount(61);
  await expect(picker.getByRole("link", { name: "Create new container", exact: true })).toBeVisible();
  await list.press("End");
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await picker.getByRole("link", { name: "Create new container", exact: true }).click();
  await expect(picker).toBeHidden();
  const database = explorer.getByRole("combobox", { name: "Choose an existing database" });
  await expect(database.getByText(databaseId, { exact: true })).toBeVisible();
  await explorer.getByPlaceholder("e.g., Container1", { exact: true }).fill(newContainerId);
  await explorer.getByPlaceholder(/first partition key/).fill("/id");
  await explorer.getByRole("button", { name: "OK", exact: true }).click();
  const wizard = explorer.getByRole("dialog", { name: "New copy job", exact: true });
  await expect(wizard.getByRole("heading", { name: "New copy job", exact: true })).toBeVisible();
  await wizard.getByRole("button", { name: "Close New copy job", exact: true }).click();
  await expect(explorer.getByRole("tab", { name: /OneLake copy jobs/, selected: true })).toBeVisible();
});
