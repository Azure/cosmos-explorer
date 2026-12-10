# Reverse ETL: Fabric and Azure Storage first-party app (FPA) preauthorization plan

Status: draft, updated 2026-12-10. Owner: Data Explorer team.

Decision (2026-12-04): Reverse ETL needs **two** preauthorizations for Data Explorer (`203f1145`):

1. **Fabric** (`00000009`): workspaces, items, connections, copy jobs (section 4.1).
2. **Azure Storage** (`e406a681`), `user_impersonation`: the OneLake table API, selected for listing
   warehouse and schema-enabled lakehouse tables without exporting definitions or running compute (section 4.2).

The full v1 permission list, including the roles the signed-in user needs, is in section 4.

**Credential decision (2026-12-10):** the copy job writes to Cosmos DB through a connection that uses the
**workspace identity**. That's the end goal, and v1 implements it first:

1. Check whether the selected workspace has an identity (Get Workspace); if not, create it (Provision Identity,
   workspace Admin).
2. Check the identity's Cosmos DB data-plane role on the container (ARM `sqlRoleAssignments`); if it can't write,
   grant Cosmos DB Built-in Data Contributor scoped to the container.
3. Create or reuse a `WorkspaceIdentity` Cosmos DB connection for this account, then configure and run the copy job.

OAuth2 with the user's own identity comes later, once Fabric accepts it for Cosmos DB connections (rejected today
with `OAuthNotSupportedForConnection`; Feature 2269510). It's an addition, not a replacement: workspace identity
remains the default.

**v1 scope (2026-12-04):** no column mapping, so v1 needs only the list of source tables, not their columns.
Sources are lakehouse tables (with and without schemas) and warehouse tables; Fabric SQL databases and lakehouse
Files are out of scope. The user picks the table from a list; typing it isn't acceptable. With only the Fabric token:

- Warehouse: Get Warehouse Definition lists the tables (`Warehouse.ReadWrite.All` or `Item.ReadWrite.All`; the user
  needs Contributor, which creating a copy job already requires). See 4.4.
- Lakehouse without schemas: Fabric List Tables (`Lakehouse.Read.All`).
- **Lakehouse with schemas:** Fabric List Tables returns 400 (verified 2026-12-04, see 4.4). No documented
  read-only Fabric-token catalog-list endpoint was identified. Fabric-token alternatives such as Livy execute Spark
  code rather than directly listing metadata. The Fabric portal enables schemas by default for new lakehouses.

**Decision:** v1 must support both kinds of lakehouse, so v1 keeps the Storage ask (2). With it, the OneLake table
API lists the tables of every lakehouse and warehouse through one code path, and `Warehouse.ReadWrite.All` isn't
needed. In parallel, ask the Lakehouse team for List Tables on schema-enabled lakehouses; if it ships first, v1 can
drop Storage and use Get Warehouse Definition for warehouses.

**Verification caveat:** Storage is not the only technically possible route. Fabric Livy can run Spark catalog
queries with Fabric-audience permissions, including `Code.AccessStorage.All`; the client need not acquire a
Storage token itself. SQL/TDS and SQL endpoint metadata refresh are other routes with protocol or side-effect
trade-offs. None is realistic for a browser-only table picker: Livy starts Spark compute and needs code-execution
scopes, TDS needs a backend, and metadata refresh changes state and isn't a table-list API. OneLake remains the
selected read-only catalog API for v1 ([Lakehouse REST API](https://learn.microsoft.com/fabric/data-engineering/lakehouse-api#list-the-tables-in-a-lakehouse),
[OneLake table API authentication](https://learn.microsoft.com/fabric/onelake/table-apis/table-apis-overview),
[Livy scopes](https://learn.microsoft.com/fabric/data-engineering/get-started-api-livy-session)).

Sources:

- C23 Azure Portal Reverse ETL PRD and TypeScript technical spec (Portal Feature 5594168, C23 hub 4511211)
- [First Party App Shiproom ASK](https://dev.azure.com/powerbi/Trident/_wiki/wikis/Trident.wiki/31150/First-Party-App-Shiproom-ASK) (process)
- Existing draft ask: [#2494042 Pre-authorize Cosmos DB Data Explorer for Fabric API](https://dev.azure.com/powerbi/Trident/_workitems/edit/2494042) (PPE, state **New**)
- OAuth connection dependency: [Feature 2269510 Create and enumerate Cosmos DB v2 connections for Mirroring](https://dev.azure.com/powerbi/Power%20Query/_workitems/edit/2269510) (state New, target 2026-12-26, owner Abhishek Narain)
- Fabric REST API reference ("Required Delegated Scopes" section of each API page)
- Live checks from the Data Explorer Reverse ETL API checks pane against MSIT (`msitapi.fabric.microsoft.com`,
  `msit-onelake.table.fabric.microsoft.com`), 2026-11-27 to 2026-12-04, using Azure CLI test tokens

## 1. Why we need this

Data Explorer calls the Fabric REST API on behalf of the signed-in user. Today the token request fails with:

> AADSTS65002: Consent between first party application '203f1145-856a-4232-83d4-a43568fba23d' and first party
> resource '00000009-0000-0000-c000-000000000000' must be configured via preauthorization.

A Microsoft-owned (first-party) client can't use ordinary user or admin consent against another first-party API.
The resource owner (Fabric / Power BI) must add our client to its `preAuthorizedApplications` with the delegated
scopes we need. That change is requested through the FirstPartyApp Shiproom.

| Role                         | Value                                                                                             |
| ---------------------------- | ------------------------------------------------------------------------------------------------- |
| Client to preauthorize       | Data Explorer, `203f1145-856a-4232-83d4-a43568fba23d` ([MsalUtils.ts](../src/Utils/MsalUtils.ts)) |
| Resource (app to be changed) | Power BI Service / Fabric public API, `00000009-0000-0000-c000-000000000000`                      |
| Permission type              | Delegated (on behalf of the signed-in user)                                                       |
| Token audience               | `https://api.fabric.microsoft.com`                                                                |

Data Explorer uses the same client ID in Azure Portal (iframe) and on cosmos.azure.com, so one preauthorization per
environment covers both hosts.

The OneLake table API needs a second token, for Azure Storage, which is blocked the same way (verified 2026-11-27):

| Role                         | Value                                                                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Client to preauthorize       | Data Explorer, `203f1145-856a-4232-83d4-a43568fba23d`                                                                                 |
| Resource (app to be changed) | Azure Storage, `e406a681-f3d4-42a8-90b6-c2b029497af1`                                                                                 |
| Permission                   | Delegated `user_impersonation` (Storage's only delegated scope)                                                                       |
| Token audience               | `https://storage.azure.com`                                                                                                           |
| Used only for                | OneLake table API (`onelake.table.fabric.microsoft.com`). v1: list schemas and tables. Later (column mapping): get a table's columns. |

The Azure CLI (`04b07795-8ddb-461a-bbee-02f9e1bf7b46`) is already preauthorized on both resources, which is why
`az account get-access-token` tokens work for testing while Data Explorer's own requests fail with AADSTS65002.

Precedent: the Cosmos DB Portal Extension client (`4f8d3fcc-c1ad-411c-8421-c7a41b65ff5f`) was preauthorized on
`00000009` for `Workspace.Read.All` in PPE (#1733140) and PROD (#1809074).

## 2. Architecture assumption: browser only, no BFF

The technical spec describes a Portal BFF/orchestrator between the React UI and Fabric. **We are not building it.**
Data Explorer (React, in the browser) calls Fabric REST directly with the user's delegated token. This changes how
some spec requirements are met, but not which Fabric scopes are needed: the same Fabric APIs are called, only from
the browser instead of a server.

| Spec BFF responsibility                                                               | Browser-only approach                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Build `copyjob-content.json` server-side; reject browser-supplied definitions (FR-07) | Build it client-side from typed, validated inputs. This isn't a privilege boundary: the call uses the user's own token, Fabric authorizes it, and the user could create the same Copy Job in the Fabric UI. Validation is for correctness.     |
| Server-issued idempotency key, association store (FR-10, FR-11)                       | Fabric is the system of record. Mark Copy Jobs we create (for example, a description containing a hash of the container ARM ID) and find them with List Items. Keep the non-secret draft (IDs only) in `localStorage`, keyed by the container. |
| Polling and retries on the server                                                     | Poll from the browser, honoring `Retry-After`. If the tab closes, the Copy Job keeps running in Fabric. On reopen, resume from List Item Job Instances.                                                                                        |
| CSRF protection, allowlisted origins                                                  | No CSRF surface (no server). Keep the fixed `https://api.fabric.microsoft.com` origin, client-built URLs, and `redirect: "error"`.                                                                                                             |
| "Do not persist Fabric tokens in browser state" (PRD section 7)                       | The shared Explorer MSAL instance caches tokens in `localStorage`. Use a separate MSAL instance with an in-memory cache for Fabric tokens, re-acquired silently from the signed-in session.                                                    |

### Alternative considered: build the UI in the Fabric extension (dropped, 2026-11-27)

The wizard could live in the Cosmos DB Fabric extension (`CDB-Native-UX`), launched from a worker action in
`index.worker.ts` since no artifact is opened. The Fabric host issues tokens to the extension
(`extensionClient.auth.getAccessToken`), so no Fabric or OneLake preauthorization would be needed.

Dropped for now because:

- It contradicts the PRD's no-redirect experience starting from the container in Azure portal.
- Picking and validating the Azure Cosmos DB destination needs ARM (and possibly data-plane) tokens from the Fabric
  host, which the extension doesn't use today and which is unverified.
- It overlaps Data Factory's existing Copy Job wizard, needs a manifest change in the Fabric clients registry, and
  shares no code with Data Explorer.

## 3. API inventory and required delegated scopes

Flow from the PRD (section 4) and the spec's Fabric adapters (section 5), mapped to each API's required scopes.

| Step                                                               | Fabric API                                                                                                                                                                    | Accepted delegated scopes                                             | Covered by                                                      |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------- |
| Pick workspace (role filter)                                       | [List Workspaces](https://learn.microsoft.com/rest/api/fabric/core/workspaces/list-workspaces) `GET /workspaces?roles=Admin,Member,Contributor`                               | `Workspace.Read.All` or `Workspace.ReadWrite.All`                     | `Workspace.Read.All`                                            |
| Pick Lakehouse/Warehouse; find our existing Copy Jobs              | [List Items](https://learn.microsoft.com/rest/api/fabric/core/items/list-items) `GET /workspaces/{id}/items?type=...`                                                         | `Workspace.Read.All` or `Workspace.ReadWrite.All`                     | `Workspace.Read.All`                                            |
| Warehouse SQL endpoint for the copy job source                     | [Get Warehouse](https://learn.microsoft.com/rest/api/fabric/warehouse/items/get-warehouse) `properties.connectionString`                                                      | `Warehouse.Read.All` or `Item.Read.All`                               | `Warehouse.Read.All`                                            |
| List tables (non-schema lakehouse only; fallback)                  | [List Tables](https://learn.microsoft.com/rest/api/fabric/lakehouse/tables/list-tables) (preview)                                                                             | `Lakehouse.Read.All` or `Lakehouse.ReadWrite.All`                     | Optional `Lakehouse.Read.All` (v1 lists tables through OneLake) |
| List warehouse tables without Storage (fallback)                   | [Get Warehouse Definition](https://learn.microsoft.com/rest/api/fabric/warehouse/items/get-warehouse-definition) `?format=sqlproj` (LRO)                                      | `Warehouse.ReadWrite.All` or `Item.ReadWrite.All`                     | Not requested in v1                                             |
| List SQL database tables (out of v1)                               | [Get SQL Database Definition](https://learn.microsoft.com/rest/api/fabric/sqldatabase/items/get-sql-database-definition) `?format=sqlproj` (LRO)                              | `SQLDatabase.ReadWrite.All` or `Item.ReadWrite.All`                   | Not requested in v1                                             |
| Find a reusable Cosmos DB connection                               | [List Connections](https://learn.microsoft.com/rest/api/fabric/core/connections/list-connections)                                                                             | `Connection.Read.All` or `Connection.ReadWrite.All`                   | `Connection.ReadWrite.All`                                      |
| Create the Cosmos DB connection (workspace identity; OAuth2 later) | [Create Connection](https://learn.microsoft.com/rest/api/fabric/core/connections/create-connection) `POST /connections`                                                       | `Connection.ReadWrite.All`                                            | `Connection.ReadWrite.All` (re-check for OAuth2 later, see 4.3) |
| Create Copy Job with definition                                    | [Create Copy Job](https://learn.microsoft.com/rest/api/fabric/copyjob/items/create-copy-job) (201, or LRO)                                                                    | `CopyJob.ReadWrite.All` or `Item.ReadWrite.All`                       | `CopyJob.ReadWrite.All`                                         |
| Set source, destination and mode                                   | [Update Copy Job Definition](https://learn.microsoft.com/rest/api/fabric/copyjob/items/update-copy-job-definition) (200, or LRO)                                              | `CopyJob.ReadWrite.All` or `Item.ReadWrite.All`                       | `CopyJob.ReadWrite.All`                                         |
| Verify the stored definition                                       | [Get Copy Job Definition](https://learn.microsoft.com/rest/api/fabric/copyjob/items/get-copy-job-definition)                                                                  | `CopyJob.ReadWrite.All` or `Item.ReadWrite.All`                       | `CopyJob.ReadWrite.All`                                         |
| Poll LRO                                                           | [Get Operation State](https://learn.microsoft.com/rest/api/fabric/core/long-running-operations/get-operation-state)                                                           | Same token as the originating call                                    | (none extra)                                                    |
| Run now                                                            | [Run On Demand Item Job](https://learn.microsoft.com/rest/api/fabric/core/job-scheduler/run-on-demand-item-job)                                                               | `CopyJob.Execute.All` or `Item.Execute.All`                           | `CopyJob.Execute.All`                                           |
| Cancel run                                                         | [Cancel Item Job Instance](https://learn.microsoft.com/rest/api/fabric/core/job-scheduler/cancel-item-job-instance)                                                           | `CopyJob.Execute.All` or `Item.Execute.All`                           | `CopyJob.Execute.All`                                           |
| Run status / history                                               | [Get Item Job Instance](https://learn.microsoft.com/rest/api/fabric/core/job-scheduler/get-item-job-instance), List Item Job Instances                                        | `CopyJob.Read.All`/`ReadWrite.All` or `Item.Read.All`/`ReadWrite.All` | `CopyJob.ReadWrite.All`                                         |
| Show schedule                                                      | [List Item Schedules](https://learn.microsoft.com/rest/api/fabric/core/job-scheduler/list-item-schedules)                                                                     | `CopyJob.Read.All`/`ReadWrite.All` or `Item.Read.All`/`ReadWrite.All` | `CopyJob.ReadWrite.All`                                         |
| **Create schedule**                                                | [Create Item Schedule](https://learn.microsoft.com/rest/api/fabric/core/job-scheduler/create-item-schedule)                                                                   | **`Item.Execute.All` and `Item.ReadWrite.All`** (generic only)        | Needs both generic scopes                                       |
| **Edit / pause schedule**                                          | [Update Item Schedule](https://learn.microsoft.com/rest/api/fabric/core/job-scheduler/update-item-schedule) (`enabled: false` pauses)                                         | **`Item.Execute.All` and `Item.ReadWrite.All`** (generic only)        | Needs both generic scopes                                       |
| Read the workspace identity                                        | [Get Workspace](https://learn.microsoft.com/rest/api/fabric/core/workspaces/get-workspace) `workspaceIdentity.servicePrincipalId`                                             | `Workspace.Read.All` or `Workspace.ReadWrite.All`                     | `Workspace.Read.All`                                            |
| Create the workspace identity when none exists                     | [Provision Identity](https://learn.microsoft.com/rest/api/fabric/core/workspaces/provision-identity) (LRO; workspace Admin); Deprovision Identity in the API checks pane only | `Workspace.ReadWrite.All`                                             | `Workspace.ReadWrite.All`                                       |

APIs outside Fabric (other token audiences):

| Step                                                                         | API                                                                                                                                                    | Token / permission                                                                                                    |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| List schemas and tables (lakehouse, schema-enabled lakehouse, and warehouse) | OneLake `GET /delta/{ws}/{item}/api/2.1/unity-catalog/schemas?catalog_name={item}`, `…/tables?catalog_name={item}&schema_name={schema}` (`page_token`) | Storage `user_impersonation` (section 4.2)                                                                            |
| Column names and types for mapping (later release, not v1)                   | OneLake `GET …/unity-catalog/tables/{item}.{schema}.{table}` (`columns[].name`, `type_name`, `type_text`, `nullable`, `position`)                      | Storage `user_impersonation` (section 4.2)                                                                            |
| Check and grant the workspace identity's write access to the container       | ARM `GET/PUT/DELETE {account}/sqlRoleAssignments[/{guid}]`, `GET {account}/sqlRoleDefinitions/{id}` (`api-version=2025-04-15`)                         | The ARM token Data Explorer already has; the user needs `sqlRoleAssignments/read`, `/write`, `/delete` on the account |

## 4. Permissions to request

**v1 summary** (lakehouse and warehouse tables, picked from a list; no column mapping, no schedules, no Fabric SQL
databases, no lakehouse Files):

| Kind                              | Permission                                                                                                                                        | Needed for                                                                                                                                       |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Fabric delegated scopes, required | `Workspace.Read.All`, `Workspace.ReadWrite.All`, `Warehouse.Read.All`, `Connection.ReadWrite.All`, `CopyJob.ReadWrite.All`, `CopyJob.Execute.All` | Workspaces and items, creating the workspace identity when none exists, warehouse SQL endpoint, Cosmos DB connection, copy job create/run/status |
| Fabric delegated scopes, optional | `Lakehouse.Read.All`                                                                                                                              | Table list fallback for lakehouses without schemas, while the Storage ask is pending                                                             |
| Azure Storage delegated scope     | `https://storage.azure.com/user_impersonation`                                                                                                    | OneLake table API: list schemas and tables of lakehouses (with and without schemas) and warehouses                                               |
| ARM (already acquired)            | No new scope                                                                                                                                      | Read and grant the workspace identity's Cosmos DB data role on the container                                                                     |
| User: Fabric workspace role       | Contributor, Member or Admin; **Admin** only to create the workspace identity                                                                     | Create and run copy jobs, read the source item                                                                                                   |
| User: Azure Cosmos DB account     | `Microsoft.DocumentDB/databaseAccounts/sqlRoleAssignments/read`, `/write`, `/delete` (for example DocumentDB Account Contributor)                 | Grant or remove the workspace identity's write access; not needed if an admin grants it                                                          |
| Workspace identity (runtime)      | Cosmos DB Built-in Data Contributor, scoped to the container                                                                                      | The copy job writes documents with it (v1 credential and end goal; OAuth2 later, see the credential decision above)                              |

Schedules (phase 2) add `Item.ReadWrite.All` and `Item.Execute.All`. Column mapping (later release) uses the same
Storage scope, with Get Table added.

### 4.1 Fabric scopes (this ask, on `00000009`)

**Phase 1 (v1, internal dogfood in PPE):** no schedules. The PRD dogfood scope is batch append, run now, status.

Required:

```
Workspace.Read.All, Workspace.ReadWrite.All, Warehouse.Read.All, Connection.ReadWrite.All, CopyJob.ReadWrite.All, CopyJob.Execute.All
```

Optional (ask reviewers; can be dropped without blocking v1):

```
Lakehouse.Read.All
```

**Phase 2 (private preview, schedules):** add the two generic scopes the Job Scheduler requires.

```
Item.ReadWrite.All, Item.Execute.All
```

| Scope                                    | Decision                            | Reason                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Workspace.Read.All`                     | Required                            | List workspaces and items; read the workspace identity. Already used by the current pane.                                                                                                                                                                                                                                                                                                                                                                                                       |
| `Warehouse.Read.All`                     | Required (already in #2494042)      | Get Warehouse returns the warehouse's SQL endpoint, which a warehouse copy job source requires (`endPoint`). Found on 2026-12-01; this reverses the earlier "don't request".                                                                                                                                                                                                                                                                                                                    |
| `Connection.ReadWrite.All`               | Required                            | Create or reuse the `WorkspaceIdentity` Cosmos DB connection. Re-check against the final OAuth contract (Feature 2269510) when OAuth2 is added.                                                                                                                                                                                                                                                                                                                                                 |
| `CopyJob.ReadWrite.All`                  | Required                            | Create, configure, and read Copy Jobs, job status, and schedules.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `CopyJob.Execute.All`                    | Required                            | Run and cancel Copy Jobs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `Workspace.ReadWrite.All`                | Required                            | Provision Identity (`POST /workspaces/{id}/provisionIdentity`) needs it. v1 creates the workspace identity when the selected workspace has none: **Create workspace identity** first reads the workspace (Get Workspace) and provisions only if no identity exists (the caller must be a workspace Admin). Workspace identity is the only Cosmos DB credential that works today (4.4). It's the broadest Fabric scope we ask for, and Deprovision Identity uses it in the API checks pane only. |
| `Lakehouse.Read.All`                     | Optional                            | Fabric List Tables for lakehouses without schemas. v1 lists every table through OneLake (4.2), so this is only a fallback while the Storage ask is pending.                                                                                                                                                                                                                                                                                                                                     |
| `Item.ReadWrite.All`, `Item.Execute.All` | Phase 2 only                        | Create Item Schedule and Update Item Schedule accept only these generic scopes. Ask the Fabric API owners whether the specific `CopyJob.*` scopes will be accepted; if so, skip phase 2.                                                                                                                                                                                                                                                                                                        |
| `SQLDatabase.Read.All`                   | Don't request in v1                 | Fabric SQL database sources are out of v1. Add it (same resource) if they come into scope: Get SQL Database returns the server and database name a copy job source likely needs.                                                                                                                                                                                                                                                                                                                |
| `Warehouse.ReadWrite.All`                | Don't request in v1 (fallback only) | Get Warehouse Definition lists a warehouse's tables with only a Fabric token (verified 2026-12-04, see 4.4). v1 needs Storage for schema-enabled lakehouses anyway, and OneLake also lists warehouse tables, so this is only needed if Storage is dropped. It's a write scope used only to read; phase 2's `Item.ReadWrite.All` also covers it.                                                                                                                                                 |
| `Lakehouse.ReadWrite.All`                | Don't request                       | Fabric is the source. The Copy Job reads it with the connection's identity, not our token. A lakehouse definition doesn't list tables either (only `lakehouse.metadata.json` and `shortcuts.metadata.json`).                                                                                                                                                                                                                                                                                    |

Note: once phase 2 grants `Item.ReadWrite.All` and `Item.Execute.All`, the `CopyJob.*` scopes become redundant.
Keep requesting the specific scopes so phase 1 code doesn't change. Reviewers may prefer dropping them; either
works.

### 4.2 Azure Storage scope (separate ask, on `e406a681`): required

```
https://storage.azure.com/user_impersonation
```

**Why it's selected for v1.** OneLake's documented table-listing API requires a Storage-audience token. The table
below concerns direct catalog APIs, not executing Spark code through Livy or triggering SQL metadata refresh.
Those are Fabric-token alternatives, but involve compute or side effects rather than a read-only table picker.
For warehouses and SQL databases, the item definition is also a Fabric-only alternative, with a write scope (see 4.4):

| Capability                                                                                | In v1                 | With only the Fabric scopes                                                                                               | With Storage `user_impersonation`                                                  |
| ----------------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| List warehouse (and SQL database) tables                                                  | Yes (warehouses only) | Possible with a write scope: Get Warehouse Definition (`Warehouse.ReadWrite.All` or `Item.ReadWrite.All`), see 4.4        | OneLake lists schemas and tables                                                   |
| List tables in a schema-enabled lakehouse                                                 | Yes                   | Fabric List Tables returns HTTP 400 `UnsupportedOperationForSchemasEnabledLakehouse`; Livy is a compute-based alternative | OneLake lists schemas and tables                                                   |
| Column names and data types (lakehouse)                                                   | No                    | Not possible: Fabric List Tables returns only name, type, format and location. A Fabric token on OneLake returns 401.     | OneLake returns columns with types                                                 |
| Column names and data types (warehouse, SQL database)                                     | No                    | Possible by parsing the `CREATE TABLE` statements in the definition (same write scope, see 4.4)                           | OneLake returns columns with types                                                 |
| Column mappings (for example, map a column to the container's partition key path or `id`) | No                    | Only by having the user type column names                                                                                 | Pick from real column names and types                                              |
| List lakehouse Files, and read a file's column types                                      | No                    | Not possible: no Fabric REST API lists or reads Files                                                                     | OneLake file API lists files; ranged reads give CSV, TSV, JSON and Parquet columns |

The SQL analytics endpoint has the full catalog but uses TDS, which browsers can't open. Fabric GraphQL needs an
extra item per source. Neither is a practical alternative.

**What it doesn't affect.** The copy itself runs in Fabric with the destination connection's credential, so a copy
job without mappings works without Storage (see 4.4). In v1, Storage is requested for table selection, including
schema-enabled lakehouses, not for column mapping. Column inspection and mapping are later-release concerns.

**Risk for review.** `user_impersonation` is all-or-nothing: Storage has no narrower delegated scope. The token
works on every storage account and OneLake item the user can reach. Mitigations to put in the ask:

- Request the Storage token only when the user reaches the table step, not at sign-in.
- Keep it in a memory-only MSAL cache; never persist or log it.
- Send it only to the OneLake table host (`onelake.table.fabric.microsoft.com`), only for the workspace and item the
  user selected; never to Blob, DFS or other storage hosts. URLs are built client-side, and redirects are refused.
- Only `GET` calls. v1: list schemas and list tables. The later mapping release adds Get Table (a table's columns).
  No writes, and no reads of data files.
- Ask the OneLake team whether a narrower, Fabric-scoped OneLake permission exists or is planned (open question).

**Process.** Storage preauthorization is owned by the Azure Storage team, not the Fabric shiproom. Find their
first-party app intake (fill in) and file a separate ask per environment; see section 5.2.

### 4.3 Other needs outside these asks

These use other token audiences. Preauthorization on `00000009` doesn't cover them.

| Need                                                                                 | Resource / audience                                                                            | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Action                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Source table list (v1); columns for the later mapping step                           | OneLake table API, audience `https://storage.azure.com/` (Azure Storage, `user_impersonation`) | See 4.2.                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Separate Storage ask (4.2, 5.2). On 2026-11-27, Data Explorer's request failed with AADSTS65002 for resource `e406a681-f3d4-42a8-90b6-c2b029497af1`. Warehouse items work with the OneLake table API (verified 2026-12-01: it listed `dbo.Medallion` with column types). |
| Warehouse views (PRD: "schema/table or view")                                        | SQL analytics endpoint (TDS)                                                                   | Views aren't Delta tables in OneLake, and the browser can't use TDS.                                                                                                                                                                                                                                                                                                                                                                                             | Drop views from MVP, or get a REST source-catalog API from DI.                                                                                                                                                                                                           |
| Column names and types of lakehouse **files** (CSV, Parquet, JSON); not in v1        | None public (2026-12-04)                                                                       | The OneLake table API covers Delta tables only; the OneLake file API returns bytes, not schemas. The copy job wizard gets schemas from the DI workload's internal endpoints (captured 2026-12-04, see 4.4). `OPENROWSET` with `sp_describe_first_result_set` infers file schemas on the SQL analytics endpoint, but only over TDS. The Livy (Spark) API is HTTP but needs a tenant setting, Contributor, broad `Code.*` scopes, and a Spark session per request. | Ask DI (Feature 4673044) for a public source-schema or preview API for copy job sources, covering files and tables. Reading files in the browser was prototyped and removed (2026-12-04, see 4.4).                                                                       |
| Cosmos DB v2 OAuth connection credential (later release; v1 uses workspace identity) | Defined by OAuth Feature 2269510 (expected end of September, not shipped)                      | The spec gates `ReverseEtlOAuthConnectionCreation` on it. The browser may need a Cosmos-audience token or an auth code to create the connection.                                                                                                                                                                                                                                                                                                                 | Not blocking v1. Before adding OAuth2, get the final contract: payload, delegated scopes, token audience, refresh behavior. Any new audience needs its own preauthorization.                                                                                             |
| Azure control plane / Cosmos data plane validation                                   | ARM and Cosmos tokens Data Explorer already acquires                                           | Destination checks (container, partition key, network mode)                                                                                                                                                                                                                                                                                                                                                                                                      | None                                                                                                                                                                                                                                                                     |

### 4.4 Findings from the API checks (MSIT, 2026-11-30 to 2026-12-04)

Copy job and connections:

- A copy job definition built from the browser works: lakehouse table source (`LakehouseTable`, referenced by workspace and item ID with no saved lakehouse connection) and Cosmos DB destination (`CosmosDbSqlApiCollection`, connection type `CosmosDb`, `database`, `container`, `Upsert`). `updateDefinition` returned HTTP 200 and `getDefinition` returned it unchanged except for a generated activity ID.
- Cosmos DB connection credential (decided 2026-12-10: workspace identity first, OAuth2 later). A run through a **Workspace identity** connection read all 69,557 source rows and then wrote 0 rows for over 10 minutes, because the workspace had no workspace identity; v1 therefore checks for the identity and its Cosmos DB role before configuring the job. The options:
  - **Workspace identity (v1, end goal):** the workspace needs an identity, and that identity needs a Cosmos DB data-plane role on the account. Data Explorer can create both (below). The connection keeps working for scheduled runs without depending on any user's sign-in.
  - **OAuth2 (the user's Microsoft Entra ID), later:** the Fabric UI can create these. The REST API has an undocumented OAuth2 form, `{ "credentialType": "OAuth2", "useCallerIdentity": true }` (Fabric requires `useCallerIdentity` and only accepts `true`), but on 2026-12-02 it rejected the CosmosDB kind with `OAuthNotSupportedForConnection` ("Kind 'CosmosDB' is not allowed to be configured using OAuth tokens"), even though Supported Connection Types lists OAuth2 for it. Add it as an option once Fabric allows it (likely Feature 2269510); the API checks pane already sends this request.
  - **Workspace identity setup from Data Explorer:** Get Workspace (`Workspace.Read.All`) returns the identity's `servicePrincipalId`. Data Explorer then reads the account's `sqlRoleAssignments` through ARM, using the ARM token it already has, to check that a role covering the container allows `readMetadata` and `items/upsert`. If it doesn't, Data Explorer can create a Cosmos DB Built-in Data Contributor assignment scoped to that container (`PUT …/sqlRoleAssignments/{guid}`). This needs no new Fabric scope, but the user needs `Microsoft.DocumentDB/databaseAccounts/sqlRoleAssignments/read` and `/write` on the account, for example Owner or DocumentDB Account Contributor. New assignments can take a few minutes to take effect.
  - **Key:** not supported. Reverse ETL won't create key-based connections.
- Fabric returns Cosmos DB connection paths as JSON (`{"host":"https://<account>.documents.azure.com:443/"}`). Match the account by parsing out the host.
- A warehouse source, captured from a copy job configured in the Fabric UI (2026-12-01), is `DataWarehouseTable` with connection type `DataWarehouse`. Its `typeProperties` are `workspaceId`, `artifactId` and `endPoint` (the warehouse's SQL host from Get Warehouse), and `datasetSettings` hold `schema` and `table`. The Fabric UI also attaches the user's `Warehouse` OAuth2 connection. A run on 2026-12-02 without that connection (the source referenced only by workspace and item ID) read the warehouse table and failed only on the destination side (Cosmos DB 429), so the browser doesn't need to create or find a source connection, for lakehouses or warehouses.
- An end-to-end run through an OAuth2 connection wrote documents, then failed after about 4½ minutes with `UserErrorDataStoreServiceThrottling` (Cosmos DB 429, substatus 3200). The container had autoscale up to 1,000 RU/s, full indexing and 69,557 source rows. Account metrics for the run show 10,343 bulk (207) responses, 1,902 throttled (429) responses, and normalized RU at 100% for 6 minutes. The copy job writes as fast as it can and doesn't pace itself to the container's throughput, and the definition had `retry: 0`. Before starting a run, Data Explorer, which already knows the container's throughput, should warn when the estimated write cost far exceeds it, or offer a temporary scale-up. An upsert copy is safe to retry, so a nonzero retry policy is reasonable.
- Captured from the browser (HAR, 2026-12-04): Create Copy Job returned **201** with the item (no long-running operation), Update Copy Job Definition **200** with an empty body, Get Copy Job Definition **200** with the definition unchanged plus a generated activity `id` and a `.platform` part, Run **202**, and the run was **InProgress** about 3 minutes later. The source was a lakehouse table referenced by ID with no source connection; the destination used a Workspace identity connection. Fabric exposes only `RequestId` and `Date` to the browser across origins, so `Location` on a 202 can't be read: poll the item, workspace or job instances instead.
- A Workspace identity connection works once the workspace has an identity with a Cosmos DB data role. A newly created workspace identity can take a few minutes to appear in Microsoft Entra ID; until then, creating a Cosmos DB role assignment for it fails with "The provided principal ID … was not found in the AAD tenant". Retry for about a minute, then ask the user to try again.

Mapping, partition key and `id`:

- **v1 has no column mapping**, so source columns land in documents under their own names. The container's `id`
  and partition key paths are filled only when the source table has columns with exactly those names. Otherwise,
  `id` is generated (random per run, so re-runs duplicate documents; see below), and documents without a value at
  the partition key path are stored without a partition key value (Cosmos DB behavior; untested through a copy
  job). Users who need different names or a stable `id`
  prepare the source (view, computed column, notebook) until mapping ships.

- Without column mappings (`TabularTranslator` with no `mappings`), Fabric maps source columns to document properties by name, so a copy works without knowing the columns.
- The partition key is a property of the container (`partitionKey.paths`), not of the copy job. Each document must contain a value at that path. When no source column has that name, a mapping must rename one (`mappings[].source.name` → `mappings[].destination.name`). Once mappings are listed, only mapped columns are copied, so every column must be listed. That requires the source column names; OneLake provides them, as do warehouse definitions (4.2). Mapping is outside v1.
- The Fabric UI writes `type` and `physicalType` on both sides of each mapping. Whether Fabric accepts mappings with names only is untested.
- Unconfirmed: whether Fabric generates `id` when the source has no `id` column, and how nested or hierarchical partition key paths are expressed in mappings. The PRD requires correct `id` and partition-key semantics, so test both before relying on automatic mapping.
- Missing `id`: Azure Data Factory's Cosmos DB connector documents that it generates an `id` when neither the source row nor a mapping provides one, and warns that upsert then can't match existing documents. Our `publicholidays` runs, with no `id` column, wrote documents, which is consistent with that. The generated value is random per run, so re-running a copy duplicates every row instead of updating it. With a container partitioned on `/id`, the generated `id` also becomes each document's partition key value.
- A deterministic `id` (for example a hash of the business-key columns) can't be computed by the copy job: `TabularTranslator` mappings only rename columns, with no expressions. It has to exist in the source: a column the user maps to `id`, a view or computed column in a warehouse or SQL database (for example `CONVERT(varchar(64), HASHBYTES('SHA2_256', CONCAT_WS('|', a, b)), 2)`), or a table prepared by a notebook or Dataflow Gen2. Data Explorer never sees the rows, so it can't generate them either. Whether copy jobs accept views as sources, and whether a numeric column mapped to `id` is converted to a string, is untested.

OneLake (Storage token):

- The OneLake table API lists schemas and tables for lakehouses (with and without schemas) and warehouses, and returns columns with `type_name` (often with `type_text` null), `nullable` and `position`. Fabric's List Tables omits the schema; such tables are under `dbo` in OneLake.
- Lakehouse **Files** (not in v1; recorded for a later release) (CSV, Parquet, JSON and other files under `Files/`) are only reachable through the OneLake file API (`onelake.dfs.fabric.microsoft.com`, ADLS Gen2-compatible), with the same Storage token: List Paths (`GET /{workspace}?resource=filesystem&recursive=true&directory={item}/Files`, paged with the `x-ms-continuation` response header) and ranged reads. CORS allows any origin and exposes all headers. Ranged reads must use explicit ranges: suffix ranges (`bytes=-N`) return the whole file.
- File column types can be read in the browser from a small part of each file: the header and sample rows of CSV and TSV (first 64 KB; types inferred), the first lines of JSON Lines, JSON files up to 1 MB, and the Parquet footer schema (last 64 KB, a second read only when the footer is larger). A prototype was verified against the lakehouse's sample Parquet files (2026-12-04), then removed from the pane: per-file reading isn't the approach we want. File schemas should come from a service API, and none is public yet (4.3).
- How the Fabric copy job wizard gets file schemas (HAR of the wizard in MSIT, 2026-12-04): it calls the Data Integration (DI) workload directly on the capacity's host, not the public Fabric API:
  - `POST https://{capacity host}.pbidedicated.windows.net/webapi/capacities/{capacityId}/workloads/DI/DiService/direct/workspaces/{workspaceId}/enumerateItems?api-version=2022-01-01-preview` lists folders and files (`name`, `path`, `isLeaf`, `type`).
  - `POST …/executeQuery?commandBehavior=Preview&previewCount=10&api-version=2022-01-01-preview` returns `structure` (column `name`, `type`, `logicalType`, `PhysicalType`), 10 preview rows, and the detected format. CSV columns came back as `String` (no type inference); headerless files get names like `Prop_0`.
  - The body is ADF-style: a `linkedService` (`type: Lakehouse`, `workspaceId`, `artifactId`, `rootFolder: Files`), dataset settings (`DelimitedText`, `LakehouseLocation` with `folderPath` and `fileName`, delimiter and header options), `storeSettings` and `formatSettings`. The user's token travels in the body (`userToken`, audience `5d13f7d7-0567-429c-9880-320e9555e5fc`, client `871c010f-5e61-4fb1-83ac-98610a7e9110`, the Power BI web app).
  - CORS allows only the Fabric web origin (`https://msitpbidpe.powerbi.com`), the host is per capacity, and the API version is a 2022 preview. Data Explorer can't and shouldn't call it. This is the capability to ask DI to expose publicly.
- Copy job definitions with a lakehouse **file** source haven't been captured yet. Capture one from the Fabric UI before building file copies.
- **Fabric SQL database** sources (checked 2026-12-04 on `languye-sql 2024-12-05`): the OneLake table API, with the same Storage token, lists its schemas (`SalesLT`, `dbo`), tables and columns from the copy Fabric keeps in OneLake. Types are Delta types (`integer`, `string`, `timestamp`), not SQL types. Internal columns such as `MSSQL_System_Uniquifier_*` appear and should be hidden. Tables Fabric doesn't replicate to OneLake (for example, unsupported column types) won't be listed, and the copy may lag the database. Get SQL Database (`SQLDatabase.Read.All`) returns `serverFqdn` and `databaseName`. The copy job source definition for a SQL database hasn't been captured yet.
- Endpoints: production `api.fabric.microsoft.com`, `onelake.table.fabric.microsoft.com`, `onelake.dfs.fabric.microsoft.com`; MSIT `msitapi.fabric.microsoft.com`, `msit-onelake.table.fabric.microsoft.com`, `msit-onelake.dfs.fabric.microsoft.com`. MSIT accepts the same token audiences.

Warehouse and SQL database definitions (Fabric token only, checked 2026-12-04 on `languye-warehouse` and `languye-sql 2024-12-05`):

- Get Warehouse Definition (`POST /workspaces/{ws}/warehouses/{id}/getDefinition`) lists a warehouse's tables and their columns without a Storage token. The default `sqlproj` format returns one part per object, `{schema}/Tables/{table}.sql`, holding a `CREATE TABLE` statement with SQL column types (for example `[FareAmount] DECIMAL (18) NULL`). The part paths alone give the table list. Views come as `{schema}/Views/{view}.sql` with only their `SELECT`, so no column types.
- Get SQL Database Definition works the same way, but defaults to `dacpac` (a single zip file; 52 s). Pass `format=sqlproj` (12 s). Its `CREATE TABLE` statements include `IDENTITY`, constraints, defaults and user-defined types (for example `[dbo].[Name]`), and the definition also holds functions, procedures, sequences and security files.
- Both are long-running operations: 202 with `Retry-After: 20`, then about 12 to 14 seconds of polling, then `GET {Location}/result`. Unlike the copy job responses in the HAR above, these responses expose `Location`, `Retry-After` and `x-ms-operation-id` to the browser.
- Costs: a write scope (`Warehouse.ReadWrite.All`, `SQLDatabase.ReadWrite.All` or `Item.ReadWrite.All`) to read; the caller needs read and write permission on the item (workspace Contributor or higher, so Viewers can't); the whole schema comes back in one response, so cache it for the session; items with an encrypted sensitivity label need usage rights to remove the label. Data Explorer must parse T-SQL DDL for column types.
- A lakehouse definition has no tables (`lakehouse.metadata.json` was `{}`, `shortcuts.metadata.json` `[]`), so lakehouses still need Fabric List Tables (non-schema lakehouses only) or OneLake.
- Schema-enabled lakehouses with only a Fabric token (2026-12-04): List Tables returns 400 `UnsupportedOperationForSchemasEnabledLakehouse`; `GET …/lakehouses/{id}/schemas?beta=true` and `…/schemas/dbo/tables?beta=true` return 404 (only the schema-scoped Load Table exists). The lakehouse's SQL analytics endpoint has no definition (`getDefinition` returns 400 `OperationNotSupportedForItem`). Refresh SQL Endpoint Metadata returns a sync status per table, but needs `Item.ReadWrite.All` and starts a real metadata sync (up to 15 minutes by default, and it locks the endpoint), so it isn't a listing API. The Fabric portal enables schemas by default for new lakehouses; lakehouses created through the REST API don't have them unless `enableSchemas` is set.

## 5. Ask content (draft)

### 5.1 Fabric ask

File one ask per environment and phase ("FirstPartyApp Ask" work item type in `powerbi/Trident`). For PPE phase 1,
coordinate with the creator of #2494042 and update it: keep `Warehouse.Read.All` and add the scenario and API
details below.

| Field                                                                                 | Value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Title                                                                                 | `[PPE] Pre-authorize Cosmos DB Data Explorer (203f1145-856a-4232-83d4-a43568fba23d) on Power BI (00000009-0000-0000-c000-000000000000) for Reverse ETL Copy Job` (PROD: same with `[PROD]`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Type of first party app                                                               | Pre-Authorization                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| App ID to be changed                                                                  | `00000009-0000-0000-c000-000000000000`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| App to Preauthorize                                                                   | `203f1145-856a-4232-83d4-a43568fba23d`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Type of Permission                                                                    | Delegated                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Permissions today                                                                     | None                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Desired permissions                                                                   | Section 4.1, phase 1: required scopes, plus the optional ones reviewers accept (phase 2 in a follow-up ask)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Target Environment First Party                                                        | PPE, then PROD. Sovereign clouds out of scope for MVP (PRD: public network, same tenant).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Scenario overview                                                                     | Azure Cosmos DB Data Explorer (Azure Portal and cosmos.azure.com) adds "Copy data from OneLake": the user copies a Fabric Lakehouse/Warehouse table into an existing Cosmos DB container without leaving Azure portal. Data Explorer calls Fabric public REST APIs from the browser on behalf of the signed-in user to list workspaces and items, create the workspace identity if the workspace has none, create or reuse a Cosmos DB connection that uses the workspace identity, create a Copy Job, run it, and show status. All calls are user-initiated, same-tenant, and limited to items the user can access. Fabric remains the system of record for the Copy Job. Portal Feature 5594168. |
| API Calls                                                                             | Table in section 3 (method, path, scope)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Requests per second                                                                   | Per interactive user, from the browser. Setup: about 10-20 calls per wizard. Status polling at `Retry-After` intervals (around 60 s). Estimate under 1 RPS average, under 10 RPS peak during dogfood.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Security Sign off                                                                     | PPE: Not Required. PROD: Yes, link the security review work item.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Service tree id, Engineering Manager, GEM aware, Communication Posted, ConversationID | Fill in                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Test Tenant                                                                           | Data Explorer test tenant used for validation (fill in)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

PROD asks must include proof of testing (link to the PPE validation work item) and proof of security review.

### 5.2 Azure Storage ask

File with the Azure Storage first-party app owners (intake process: fill in). One ask per environment.

| Field               | Value                                                                                                                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Title               | `Pre-authorize Cosmos DB Data Explorer (203f1145-856a-4232-83d4-a43568fba23d) on Azure Storage (e406a681-f3d4-42a8-90b6-c2b029497af1) for OneLake metadata (Reverse ETL)`                        |
| App to preauthorize | `203f1145-856a-4232-83d4-a43568fba23d` (Data Explorer, Azure Portal and cosmos.azure.com)                                                                                                        |
| Resource            | Azure Storage, `e406a681-f3d4-42a8-90b6-c2b029497af1`                                                                                                                                            |
| Permission          | Delegated `user_impersonation`                                                                                                                                                                   |
| Permissions today   | None (AADSTS65002, 2026-11-27)                                                                                                                                                                   |
| Scenario            | In v1, select a table from a lakehouse (with or without schemas) or warehouse to copy into Cosmos DB. No column mapping, Fabric SQL databases, or lakehouse Files.                               |
| Calls               | OneLake table API: list schemas, then list tables in each schema, following pagination. All `GET`, user-initiated, for the selected workspace and item.                                          |
| Hosts               | `onelake.table.fabric.microsoft.com` (production), `msit-onelake.table.fabric.microsoft.com` (MSIT testing).                                                                                     |
| Requests per second | Depends on schema count and pagination; keep requests sequential and respect throttling.                                                                                                         |
| Mitigations         | Token requested only at table selection, memory-only cache, hosts and methods restricted, no persistence or logging. No file-content reads in v1.                                                |
| Fallback if denied  | Do not fall back to typed table names or silently exclude schema-enabled lakehouses. Reassess a supported Fabric-token alternative or obtain a schema-aware listing API from the Lakehouse team. |

## 6. Security review checklist (required for PROD)

- Tokens are acquired per user with MSAL (silent first, user-initiated popup as fallback). No app-only access.
- Fabric tokens live in a memory-only MSAL cache; no Fabric access or refresh token is written to `localStorage`
  (PRD section 7).
- Fabric bearer tokens go only to `https://api.fabric.microsoft.com`. Pagination URLs are built client-side;
  `continuationUri` from responses is never followed. Fetch uses `redirect: "error"`.
- Storage tokens are requested only at the table step, kept in memory only, and sent only to the OneLake table
  host with `GET` (section 4.2). v1 calls list schemas and list tables only; no file or data reads.
- Azure Cosmos DB role assignments for a workspace identity use the existing ARM token, are scoped to the target
  container, and only ever touch IDs under the selected account. Removal deletes only that identity's assignments
  on that account.
- `Workspace.ReadWrite.All` is used only to create the workspace identity when the workspace has none (and, in the
  API checks pane, to delete it), behind explicit buttons, and requires the workspace Admin role.
- The account and tenant in the token response must match the Explorer session. Tenant mismatch fails before
  connection creation (same-tenant MVP).
- The Copy Job definition is built from typed inputs; unknown properties are rejected. v1 writes no column mappings.
  No server trusts browser input, because there is no server.
- No credentials are handled by Data Explorer: runtime credentials stay in the Fabric connection.
- Telemetry never includes tokens, endpoints, table or column names, document values, or connection payloads.
- Feature flags (`ReverseEtlPortalEntryPoint` and the others in spec section 16, currently `feature.enableReverseEtl`)
  stay off by default until rollout is validated.

## 7. Plan and milestones

| #   | Step                                                                                                                                                                                                                                                                                    | Exit criteria                                        |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| 0   | Confirm with the PRD owner that the browser-only (no BFF) design and the section 2 replacements are acceptable                                                                                                                                                                          | Agreed                                               |
| 1   | File the Azure Storage preauthorization (section 5.2). Data Explorer can't get a Storage token today: on 2026-11-27, the request failed with AADSTS65002 for resource `e406a681-f3d4-42a8-90b6-c2b029497af1`. Ask the OneLake team in parallel whether a narrower OneLake scope exists. | Storage ask filed; owner and process recorded here   |
| 2   | Update #2494042 with phase 1 scopes and section 5.1 content; set **Pending**                                                                                                                                                                                                            | Approved in offline triage (Mon-Thu, around noon PT) |
| 3   | Bring open questions to Fabric 1st Party App Changes office hours (Tuesdays 13:00-13:30 PT) or `pbiappown@microsoft.com`: schedule scopes, PPE validation approach                                                                                                                      | Answers recorded here                                |
| 4   | PPE deployment (Monday batch, completes within 24 hours)                                                                                                                                                                                                                                | Ask **Deployed**                                     |
| 5   | Validate in PPE: no AADSTS65002, each phase 1 API in section 3 succeeds. Record evidence in a test work item.                                                                                                                                                                           | Ask **Validated**                                    |
| 6   | Security review (section 6)                                                                                                                                                                                                                                                             | Review work item complete                            |
| 7   | PROD ask with proof of testing and security review                                                                                                                                                                                                                                      | Approved                                             |
| 8   | PROD rollout: Mon test tenants, Tue 10%, Wed 25%, Thu 50%, Fri 100%, done the following Monday. Monitor token and Fabric 4xx/5xx; report rollback needs to `pbideplmt@microsoft.com`.                                                                                                   | Ask **Validated**, then **Closed**                   |
| 9   | Phase 2 asks (PPE, then PROD) for schedule scopes, when schedules are implemented                                                                                                                                                                                                       | Approved and validated                               |
| 10  | OAuth2 (user identity) connections, after Fabric accepts them for Cosmos DB (Feature 2269510). Add as an option next to workspace identity; re-check scopes and token audience against the final contract.                                                                              | Copy job runs through an OAuth2 connection           |

Open questions:

- Will the Job Scheduler accept `CopyJob.ReadWrite.All` and `CopyJob.Execute.All` for schedule create/update, or
  are `Item.*` scopes the only option?
- How do we validate a PPE preauthorization when Data Explorer signs in against production Entra? #1733140 (PPE)
  and #1809074 (PROD) did this for the Cosmos Portal Extension client.
- Later release (OAuth2 user identity): what delegated scopes and token audience does the Cosmos DB v2 OAuth
  connection contract (2269510) require? Feature 2269510 is written for Mirroring: confirm it also covers copy job
  destinations with the caller's identity (`OAuthNotSupportedForConnection` today). Not blocking v1.
- Who owns Azure Storage first-party preauthorization, and is there a narrower, Fabric-scoped OneLake permission
  than `user_impersonation`?
- Later release (column mapping): do copy job mappings need `type` and `physicalType`, or are names enough? How
  are nested or hierarchical partition key paths mapped?
- Later release (lakehouse Files): what does a copy job definition with a file source look like (capture one from
  the Fabric UI)? Will DI expose a public API that returns a copy job source's schema (columns and types) for files
  and tables, like the copy job wizard's preview?
- Which identity reads the source for scheduled runs, when no user starts the run? (The destination uses the
  workspace identity; confirm the source side doesn't depend on the job creator's sign-in.)
- Lakehouse team: will List Tables (or a schema-scoped list) support schema-enabled lakehouses with a Fabric token?
  If it ships, v1 can drop the Storage ask.
- Does a copy job read a schema-enabled lakehouse table with `datasetSettings.schema` set (for example
  `sales.orders`), and does `schema: "dbo"` still work for a lakehouse without schemas (OneLake reports its tables
  under `dbo`)? Capture or test one of each before v1.

## 8. Code changes after approval

- Request each operation's scopes (section 4 summary) instead of only `Workspace.Read.All` in
  [FabricWorkspaces.ts](../src/Utils/FabricWorkspaces.ts). Entra returns a token with all preauthorized scopes for
  the resource, so one token can serve the whole flow. Drop optional scopes reviewers reject.
- Move Fabric token acquisition to a separate MSAL instance with an in-memory cache.
- Map `AADSTS65002` to "Reverse ETL is not yet enabled in this environment" instead of a raw error.
- Acquire the Storage token (`https://storage.azure.com/user_impersonation`) on demand at the table step, with the
  same memory-only MSAL cache.
- Destination credential (v1): workspace identity only. Check for the identity and create it if missing, check and
  grant its Cosmos DB role on the container, then create or reuse a `WorkspaceIdentity` connection for the account.
  Don't offer OAuth2 in the product until Fabric accepts it for Cosmos DB (milestone 10).
- Later release (mapping step): compare the source columns with the container's partition key paths and `id`; when
  they don't match, ask which column feeds each and write explicit `TabularTranslator` mappings.
- Warn before a run when the estimated write cost far exceeds the container's throughput, and set a nonzero retry
  policy.
