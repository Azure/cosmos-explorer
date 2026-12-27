import { CosmosDBManagementClient } from "@azure/arm-cosmosdb";
import { expect, Page, Response, test } from "@playwright/test";

import {
  CommandBarButton,
  DataExplorer,
  generateUniqueName,
  getAccountName,
  getAzureCLICredentials,
  ONE_MINUTE_MS,
  resourceGroupName,
  subscriptionId,
  TEST_AUTOSCALE_THROUGHPUT_RU,
  TestAccount,
} from "../fx";

// The test harness URL contains authentication tokens.
test.use({ trace: "off", video: "off" });

test("saves container ingestion mode and displays the ARM expiration", async ({ page }) => {
  test.setTimeout(60_000);
  const accountName = "ingestion-mode-test";
  const subscriptionId = "00000000-0000-0000-0000-000000000000";
  const resourceGroup = "ingestion-mode-test";
  const accountPath = `/subscriptions/${subscriptionId}/resourceGroups/${resourceGroup}/providers/Microsoft.DocumentDB/databaseAccounts/${accountName}`;
  const databasePath = `${accountPath}/sqlDatabases/db`;
  const containerPath = `${databasePath}/containers/items`;
  const settingsPath = `${containerPath}/ingestionModeSettings/default`;
  const operationPath = `${accountPath}/ingestionModeOperation`;
  const container = { id: "items", partitionKey: { paths: ["/id"], kind: "Hash", version: 2 } };
  let enabled = false;
  const settingsResponse = () => ({
    properties: {
      provisioningState: "Succeeded",
      resource: enabled
        ? { requestedState: "Enable", status: "Active", activePeriodExpiresAt: "2099-12-28T08:00:00Z" }
        : { requestedState: "Disable", status: "Inactive" },
    },
  });

  await page.route(
    (url) =>
      url.hostname === `${accountName}.documents.azure.com` ||
      (url.origin === "https://127.0.0.1:1234" && /^\/proxy(\/|$)/.test(url.pathname)),
    (route) =>
      route.fulfill({
        json: new URL(route.request().url()).pathname.endsWith("/dbs/db/colls/items")
          ? container
          : { id: accountName, readableLocations: [], writableLocations: [] },
      }),
  );
  await page.route("https://management.azure.com/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    switch (url.pathname) {
      case accountPath:
        return route.fulfill({
          json: {
            id: accountPath,
            name: accountName,
            location: "West US",
            kind: "GlobalDocumentDB",
            properties: {
              documentEndpoint: `https://${accountName}.documents.azure.com/`,
              capabilities: [{ name: "EnableContainerLevelIngestionMode" }, { name: "EnableServerless" }],
              disableLocalAuth: false,
            },
          },
        });
      case `${accountPath}/listKeys`:
        return route.fulfill({ json: { primaryMasterKey: Buffer.from("test-only-key").toString("base64") } });
      case `${accountPath}/sqlDatabases`:
        return route.fulfill({ json: { value: [{ name: "db", properties: { resource: { id: "db" } } }] } });
      case `${databasePath}/containers`:
        return route.fulfill({ json: { value: [{ name: "items", properties: { resource: container } }] } });
      case `${containerPath}/storedProcedures`:
      case `${containerPath}/userDefinedFunctions`:
      case `${containerPath}/triggers`:
        return route.fulfill({ json: { value: [] } });
      case containerPath:
        return route.fulfill({ json: { name: "items", properties: { resource: container } } });
      case settingsPath:
        expect(url.searchParams.get("api-version")).toBe("2026-09-01-preview");
        if (request.method() === "PUT") {
          expect(request.postDataJSON()).toEqual({ properties: { resource: { requestedState: "Enable" } } });
          return route.fulfill({
            status: 201,
            headers: {
              Location: `${url.origin}${operationPath}`,
              "Access-Control-Expose-Headers": "Location",
            },
            json: { properties: { provisioningState: "Updating" } },
          });
        }
        expect(request.method()).toBe("GET");
        return route.fulfill({ json: settingsResponse() });
      case operationPath:
        enabled = true;
        return route.fulfill({ json: settingsResponse() });
      default:
        return route.fulfill({
          status: 404,
          json: { code: "NotFound", message: `No test resource at ${url.pathname}.` },
        });
    }
  });

  const params = new URLSearchParams({
    accountName,
    subscriptionId,
    resourceGroup,
    token: "test-only-token",
    iframeSrc: "explorer.html?platform=Portal&disablePortalInitCache&feature.enableCopilot=false",
  });
  await page.goto(`https://127.0.0.1:1234/testExplorer.html?${params}`);
  const explorer = await DataExplorer.waitForExplorer(page);
  const containerNode = await explorer.waitForContainerNode("db", "items");
  await containerNode.expand();
  await explorer.frame.getByTestId("TreeNode:db/items/Settings").click();
  const mode = explorer.frame.getByRole("radiogroup", { name: "Ingestion Mode (preview)" });
  await expect(mode.getByRole("radio", { name: "Off" })).toBeChecked();
  await mode.getByRole("radio", { name: "On" }).check();
  await expect(explorer.frame.getByText(/Standard billing applies/)).toHaveCount(0);
  await explorer.commandBarButton(CommandBarButton.Save).click();
  await expect(explorer.frame.getByText(/December 28, 2099.*Standard billing applies/)).toBeVisible();
});

test.describe("Database sorting", () => {
  const openExplorer = async (page: Page, databaseIds: string[]): Promise<DataExplorer> => {
    const accountName = "database-sorting-test";
    const subscriptionId = "00000000-0000-0000-0000-000000000000";
    const resourceGroup = "database-sorting-test";
    const accountId = `/subscriptions/${subscriptionId}/resourceGroups/${resourceGroup}/providers/Microsoft.DocumentDB/databaseAccounts/${accountName}`;

    await page.route("https://management.azure.com/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === accountId) {
        await route.fulfill({
          json: {
            id: accountId,
            name: accountName,
            location: "West US",
            kind: "GlobalDocumentDB",
            properties: {
              documentEndpoint: `https://${accountName}.documents.azure.com/`,
              capabilities: [],
              disableLocalAuth: false,
            },
          },
        });
      } else if (path === `${accountId}/listKeys`) {
        await route.fulfill({ json: { primaryMasterKey: Buffer.from("test-only-key").toString("base64") } });
      } else if (path === `${accountId}/sqlDatabases`) {
        await route.fulfill({
          json: { value: databaseIds.map((id) => ({ name: id, properties: { resource: { id } } })) },
        });
      } else if (databaseIds.some((id) => path === `${accountId}/sqlDatabases/${id}/containers`)) {
        await route.fulfill({ json: { value: [] } });
      } else if (databaseIds.some((id) => path === `${accountId}/sqlDatabases/${id}/throughputSettings/default`)) {
        await route.fulfill({
          status: 404,
          json: { code: "NotFound", message: "The test database has no shared throughput." },
        });
      } else {
        throw new Error(`Unexpected ARM request in database sorting test: ${route.request().method()} ${path}`);
      }
    });

    const params = new URLSearchParams({
      accountName,
      subscriptionId,
      resourceGroup,
      token: "test-only-token",
      iframeSrc: "explorer.html?platform=Portal&disablePortalInitCache&feature.enableCopilot=false",
    });
    await page.goto(`https://127.0.0.1:1234/testExplorer.html?${params}`);
    const explorer = await DataExplorer.waitForExplorer(page);
    await expect(explorer.frame.getByRole("tree", { name: "CosmosDB resources" })).toBeVisible();
    return explorer;
  };

  test("has an accessible name and title for each keyboard action", async ({ page }) => {
    const explorer = await openExplorer(page, ["Charlie", "Alpha", "Bravo"]);
    const databaseRows = explorer.frame
      .getByRole("tree", { name: "CosmosDB resources" })
      .getByRole("treeitem")
      .filter({ has: explorer.frame.getByText(/^(Alpha|Bravo|Charlie)$/) });
    await expect(databaseRows).toHaveText(["Alpha", "Bravo", "Charlie"]);

    const descendingButton = explorer.frame.getByRole("button", { name: "Sort databases in descending order" });
    await expect(descendingButton).toHaveAttribute("title", "Sort databases in descending order");
    await descendingButton.focus();
    await descendingButton.press("Enter");
    await expect(databaseRows).toHaveText(["Charlie", "Bravo", "Alpha"]);

    const ascendingButton = explorer.frame.getByRole("button", { name: "Sort databases in ascending order" });
    await expect(ascendingButton).toHaveAttribute("title", "Sort databases in ascending order");
    await expect(ascendingButton).toBeFocused();
    await ascendingButton.press("Space");
    await expect(databaseRows).toHaveText(["Alpha", "Bravo", "Charlie"]);

    await expect(descendingButton).toHaveAttribute("title", "Sort databases in descending order");
    await expect(descendingButton).toBeFocused();
  });

  test("is hidden with one database while search remains available", async ({ page }) => {
    const explorer = await openExplorer(page, ["Alpha"]);
    await expect(explorer.frame.getByRole("treeitem", { name: /Alpha/ })).toBeVisible();
    await expect(explorer.frame.getByRole("button", { name: /Sort databases/ })).toHaveCount(0);
    await expect(explorer.frame.getByPlaceholder("Search databases only")).toBeVisible();
  });
});

test("SQL database and container CRUD", async ({ page }) => {
  const databaseId = generateUniqueName("db");
  const containerId = "testcontainer"; // A unique container name isn't needed because the database is unique

  const explorer = await DataExplorer.open(page, TestAccount.SQL);

  const newContainerButton = await explorer.globalCommandButton("New Container");
  await newContainerButton.click();
  await explorer.whilePanelOpen(
    "New Container",
    async (panel, okButton) => {
      await panel.getByPlaceholder("Type a new database id").fill(databaseId);
      await panel.getByRole("textbox", { name: "Container id, Example Container1" }).fill(containerId);
      await panel.getByRole("textbox", { name: "Partition key" }).fill("/pk");
      await panel.getByTestId("autoscaleRUInput").fill(TEST_AUTOSCALE_THROUGHPUT_RU.toString());
      await okButton.click();
    },
    { closeTimeout: 5 * 60 * 1000 },
  );

  const databaseNode = await explorer.waitForNode(databaseId);
  const containerNode = await explorer.waitForContainerNode(databaseId, containerId);

  await containerNode.openContextMenu();
  await containerNode.contextMenuItem("Delete Container").click();
  await explorer.whilePanelOpen(
    "Delete Container",
    async (panel, okButton) => {
      await panel.getByRole("textbox", { name: "Confirm by typing the container id" }).fill(containerId);
      await okButton.click();
    },
    { closeTimeout: 5 * 60 * 1000 },
  );
  await expect(containerNode.element).not.toBeAttached();

  await databaseNode.openContextMenu();
  await databaseNode.contextMenuItem("Delete Database").click();
  await explorer.whilePanelOpen(
    "Delete Database",
    async (panel, okButton) => {
      await panel.getByRole("textbox", { name: "Confirm by typing the database id" }).fill(databaseId);
      await okButton.click();
    },
    { closeTimeout: 5 * 60 * 1000 },
  );

  await expect(databaseNode.element).not.toBeAttached();
});

test.describe("Full-text stopwords", () => {
  test.use({ actionTimeout: 30000 });

  let armClient: CosmosDBManagementClient;
  let accountName: string;
  let databaseId: string | undefined;
  let explorer: DataExplorer;
  const containerId = "stopwords";
  const additionalWords = "cosmos\nCatalog\ncosmos";
  const wordsToKeep = "the\nand";
  const inheritanceLabel = "Inherit the container's language and stopwords";

  const openPolicy = async (page: Page): Promise<DataExplorer> => {
    if (!databaseId) {
      throw new Error("The stopword test database has not been created.");
    }
    const current = await DataExplorer.open(page, TestAccount.SQL, undefined, { enablestopwordcustomization: true });
    const containerNode = await current.waitForContainerNode(databaseId, containerId);
    await containerNode.expand();
    await current.frame.getByTestId(`TreeNodeContainer:${databaseId}/${containerId}/Scale & Settings`).press("Enter");
    await current.frame.getByRole("tab", { name: "Container Policies", exact: true }).press("Enter");
    await current.frame.getByRole("tab", { name: "Full Text Policy", exact: true }).press("Enter");
    return current;
  };

  const savePolicy = async (): Promise<Response> => {
    const save = explorer.commandBarButton(CommandBarButton.Save);
    await expect(save).toBeEnabled();
    const [response] = await Promise.all([
      explorer.frame
        .page()
        .waitForResponse(
          (response) =>
            response.request().method() === "PUT" &&
            new URL(response.url()).pathname.endsWith(`/sqlDatabases/${databaseId}/containers/${containerId}`),
          { timeout: 2 * ONE_MINUTE_MS },
        ),
      save.click(),
    ]);
    expect(response.ok(), `Saving the policy returned HTTP ${response.status()}`).toBe(true);
    await expect(explorer.getConsoleHeaderStatus()).toContainText(`Successfully updated container ${containerId}`, {
      timeout: 2 * ONE_MINUTE_MS,
    });
    await expect(save).toBeDisabled({ timeout: 2 * ONE_MINUTE_MS });
    return response;
  };

  test.beforeEach(async ({ page }) => {
    databaseId = undefined;
    armClient = new CosmosDBManagementClient(getAzureCLICredentials(), subscriptionId);
    accountName = getAccountName(TestAccount.SQL);
    const account = await armClient.databaseAccounts.get(resourceGroupName, accountName);
    expect(
      account.capabilities?.map(({ name }) => name),
      "The SQL CI account must enable EnableNoSQLFullTextSearchPreviewFeatures.",
    ).toContain("EnableNoSQLFullTextSearchPreviewFeatures");

    const newDatabaseId = generateUniqueName("stopwords", { length: 8 });
    for await (const database of armClient.sqlResources.listSqlDatabases(resourceGroupName, accountName)) {
      expect(database.name).not.toBe(newDatabaseId);
    }
    databaseId = newDatabaseId;
    await armClient.sqlResources.beginCreateUpdateSqlDatabaseAndWait(resourceGroupName, accountName, databaseId, {
      resource: { id: databaseId },
      options: {},
    });
    await armClient.sqlResources.beginCreateUpdateSqlContainerAndWait(
      resourceGroupName,
      accountName,
      databaseId,
      containerId,
      {
        resource: { id: containerId, partitionKey: { paths: ["/pk"], kind: "Hash" } },
        options: { throughput: 400 },
      },
    );

    explorer = await openPolicy(page);
    await explorer.frame.getByRole("button", { name: "Create new full text search policy" }).click();
    await explorer.frame.getByRole("button", { name: "Add full text path", exact: true }).click();
    await explorer.frame.getByRole("textbox", { name: /^Path/ }).fill("/text");
    await explorer.frame.getByRole("checkbox", { name: inheritanceLabel }).check();
    const defaults = explorer.frame.getByRole("group", { name: "Default stopwords" });
    await defaults.getByRole("combobox", { name: "Stopword list" }).click();
    await explorer.frame.getByRole("option", { name: "None", exact: true }).click();
    await defaults.getByRole("textbox", { name: "Additional stopwords" }).fill(additionalWords);
    await defaults.getByRole("textbox", { name: "Words to keep" }).fill(wordsToKeep);
  });

  test.afterEach(async () => {
    test.setTimeout(2 * ONE_MINUTE_MS);
    if (!databaseId) {
      return;
    }
    await armClient.sqlResources
      .beginDeleteSqlDatabaseAndWait(resourceGroupName, accountName, databaseId)
      .catch((error: unknown) => {
        if (!error || typeof error !== "object" || !("statusCode" in error) || error.statusCode !== 404) {
          throw error;
        }
      });
    databaseId = undefined;
  });

  test("saves multiword defaults and an inherited path across reload", async ({ page }) => {
    await savePolicy();
    explorer = await openPolicy(page);
    const defaults = explorer.frame.getByRole("group", { name: "Default stopwords" });
    await expect(explorer.frame.getByRole("combobox", { name: /^Default language/ })).toContainText("English (US)");
    await expect(defaults.getByRole("combobox", { name: "Stopword list" })).toContainText("None");
    await expect(defaults.getByRole("textbox", { name: "Additional stopwords" })).toHaveValue(additionalWords);
    await expect(defaults.getByRole("textbox", { name: "Words to keep" })).toHaveValue(wordsToKeep);
    await expect(explorer.frame.getByRole("textbox", { name: /^Path/ })).toHaveValue("/text");
    await expect(explorer.frame.getByRole("checkbox", { name: inheritanceLabel })).toBeChecked();
    await expect(explorer.commandBarButton(CommandBarButton.Save)).toBeDisabled();
  });

  for (const label of ["Additional stopwords", "Words to keep"]) {
    test(`blocks invalid entries in ${label} until corrected`, async () => {
      const defaults = explorer.frame.getByRole("group", { name: "Default stopwords" });
      const field = defaults.getByRole("textbox", { name: label });
      const original = await field.inputValue();
      await field.fill(`${original}\ninvalid phrase`);
      await expect(field).toHaveAttribute("aria-invalid", "true");
      await expect(defaults.getByRole("alert")).toBeVisible();
      await expect(explorer.commandBarButton(CommandBarButton.Save)).toBeDisabled();
      await field.fill(original);
      await expect(field).not.toHaveAttribute("aria-invalid", "true");
      await expect(defaults.getByRole("alert")).toHaveCount(0);
      await expect(explorer.commandBarButton(CommandBarButton.Save)).toBeEnabled();
    });
  }

  test("discards unsaved language, preset, word-list, and path changes", async ({ page }) => {
    await savePolicy();
    const defaults = explorer.frame.getByRole("group", { name: "Default stopwords" });
    await explorer.frame.getByRole("combobox", { name: /^Default language/ }).click();
    await explorer.frame.getByRole("option", { name: "French", exact: true }).click();
    await defaults.getByRole("textbox", { name: "Additional stopwords" }).fill("galaxy\nnebula");
    await defaults.getByRole("textbox", { name: "Words to keep" }).fill("le\nla");
    await defaults.getByRole("combobox", { name: "Stopword list" }).click();
    await explorer.frame.getByRole("option", { name: "Use service default (clear custom words)", exact: true }).click();
    await explorer.frame.getByRole("textbox", { name: /^Path/ }).fill("/changed");
    await expect(explorer.commandBarButton(CommandBarButton.Save)).toBeEnabled();
    await explorer.frame.getByRole("menuitem", { name: "Discard", exact: true }).click();
    await expect(defaults.getByRole("textbox", { name: "Additional stopwords" })).toHaveValue(additionalWords);
    await expect(defaults.getByRole("textbox", { name: "Words to keep" })).toHaveValue(wordsToKeep);
    await expect(defaults.getByRole("combobox", { name: "Stopword list" })).toContainText("None");
    await expect(explorer.frame.getByRole("combobox", { name: /^Default language/ })).toContainText("English (US)");
    await expect(explorer.frame.getByRole("textbox", { name: /^Path/ })).toHaveValue("/text");
    await expect(explorer.commandBarButton(CommandBarButton.Save)).toBeDisabled();
    explorer = await openPolicy(page);
    await expect(
      explorer.frame
        .getByRole("group", { name: "Default stopwords" })
        .getByRole("textbox", { name: "Additional stopwords" }),
    ).toHaveValue(additionalWords);
    await expect(explorer.frame.getByRole("textbox", { name: /^Path/ })).toHaveValue("/text");
  });

  test("saves a path override and resets it to inherited defaults", async ({ page }) => {
    await explorer.frame.getByRole("checkbox", { name: inheritanceLabel }).uncheck();
    await explorer.frame.getByRole("combobox", { name: /^Language\b/ }).click();
    await explorer.frame.getByRole("option", { name: "French", exact: true }).click();
    const override = explorer.frame.getByRole("group", { name: "Stopwords for /text" });
    await override.getByRole("combobox", { name: "Stopword list" }).click();
    await explorer.frame.getByRole("option", { name: "None", exact: true }).click();
    await override.getByRole("textbox", { name: "Additional stopwords" }).fill("galaxy\nnebula");
    await override.getByRole("textbox", { name: "Words to keep" }).fill("le\nla");
    await savePolicy();
    explorer = await openPolicy(page);
    const persisted = explorer.frame.getByRole("group", { name: "Stopwords for /text" });
    await expect(explorer.frame.getByRole("combobox", { name: /^Language\b/ })).toContainText("French");
    await expect(persisted.getByRole("textbox", { name: "Additional stopwords" })).toHaveValue("galaxy\nnebula");
    await expect(persisted.getByRole("textbox", { name: "Words to keep" })).toHaveValue("le\nla");
    const defaults = explorer.frame.getByRole("group", { name: "Default stopwords" });
    await expect(defaults.getByRole("textbox", { name: "Additional stopwords" })).toHaveValue(additionalWords);
    await expect(defaults.getByRole("textbox", { name: "Words to keep" })).toHaveValue(wordsToKeep);
    await expect(persisted.getByRole("checkbox", { name: "Enable stopword filtering" })).toHaveCount(0);
    await explorer.frame.getByRole("checkbox", { name: inheritanceLabel }).check();
    await expect(persisted).toHaveCount(0);
    const inheritedSave = await savePolicy();
    expect(inheritedSave.request().postDataJSON()).toEqual(
      expect.objectContaining({
        properties: expect.objectContaining({
          resource: expect.objectContaining({
            fullTextPolicy: expect.objectContaining({ fullTextPaths: [{ path: "/text" }] }),
          }),
        }),
      }),
    );
    explorer = await openPolicy(page);
    await expect(explorer.frame.getByRole("checkbox", { name: inheritanceLabel })).toBeChecked();
    await expect(explorer.frame.getByRole("group", { name: "Stopwords for /text" })).toHaveCount(0);
    await explorer.frame.getByRole("checkbox", { name: inheritanceLabel }).uncheck();
    const reset = explorer.frame.getByRole("group", { name: "Stopwords for /text" });
    await expect(reset.getByRole("textbox", { name: "Additional stopwords" })).toHaveValue("");
    await expect(reset.getByRole("textbox", { name: "Words to keep" })).toHaveValue("");
  });
});
