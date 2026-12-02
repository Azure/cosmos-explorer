# Reverse ETL: Fabric first-party app (FPA) preauthorization plan

Status: draft, 2026-11-27. Owner: Data Explorer team.

Sources:

- C23 Azure Portal Reverse ETL PRD and TypeScript technical spec (Portal Feature 5594168, C23 hub 4511211)
- [First Party App Shiproom ASK](https://dev.azure.com/powerbi/Trident/_wiki/wikis/Trident.wiki/31150/First-Party-App-Shiproom-ASK) (process)
- Existing draft ask: [#2494042 Pre-authorize Cosmos DB Data Explorer for Fabric API](https://dev.azure.com/powerbi/Trident/_workitems/edit/2494042) (PPE, state **New**)
- Fabric REST API reference ("Required Delegated Scopes" section of each API page)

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

| Step                                                  | Fabric API                                                                                                                                      | Accepted delegated scopes                                             | Covered by                                                         |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Pick workspace (role filter)                          | [List Workspaces](https://learn.microsoft.com/rest/api/fabric/core/workspaces/list-workspaces) `GET /workspaces?roles=Admin,Member,Contributor` | `Workspace.Read.All` or `Workspace.ReadWrite.All`                     | `Workspace.Read.All`                                               |
| Pick Lakehouse/Warehouse; find our existing Copy Jobs | [List Items](https://learn.microsoft.com/rest/api/fabric/core/items/list-items) `GET /workspaces/{id}/items?type=...`                           | `Workspace.Read.All` or `Workspace.ReadWrite.All`                     | `Workspace.Read.All`                                               |
| Warehouse SQL endpoint for the copy job source        | [Get Warehouse](https://learn.microsoft.com/rest/api/fabric/warehouse/items/get-warehouse) `properties.connectionString`                        | `Warehouse.Read.All` or `Item.Read.All`                               | `Warehouse.Read.All`                                               |
| List tables (non-schema lakehouse only)               | [List Tables](https://learn.microsoft.com/rest/api/fabric/lakehouse/tables/list-tables) (preview)                                               | `Lakehouse.Read.All` or `Lakehouse.ReadWrite.All`                     | `Lakehouse.Read.All`                                               |
| Find a reusable Cosmos DB connection                  | [List Connections](https://learn.microsoft.com/rest/api/fabric/core/connections/list-connections)                                               | `Connection.Read.All` or `Connection.ReadWrite.All`                   | `Connection.ReadWrite.All`                                         |
| Create the Cosmos DB v2 OAuth connection              | [Create Connection](https://learn.microsoft.com/rest/api/fabric/core/connections/create-connection) `POST /connections`                         | `Connection.ReadWrite.All`                                            | `Connection.ReadWrite.All` (final OAuth contract pending, see 4.2) |
| Create Copy Job with definition                       | [Create Copy Job](https://learn.microsoft.com/rest/api/fabric/copyjob/items/create-copy-job) (LRO)                                              | `CopyJob.ReadWrite.All` or `Item.ReadWrite.All`                       | `CopyJob.ReadWrite.All`                                            |
| Edit mapping/mode                                     | [Update Copy Job Definition](https://learn.microsoft.com/rest/api/fabric/copyjob/items/update-copy-job-definition) (LRO)                        | `CopyJob.ReadWrite.All` or `Item.ReadWrite.All`                       | `CopyJob.ReadWrite.All`                                            |
| Poll LRO                                              | [Get Operation State](https://learn.microsoft.com/rest/api/fabric/core/long-running-operations/get-operation-state)                             | Same token as the originating call                                    | (none extra)                                                       |
| Run now                                               | [Run On Demand Item Job](https://learn.microsoft.com/rest/api/fabric/core/job-scheduler/run-on-demand-item-job)                                 | `CopyJob.Execute.All` or `Item.Execute.All`                           | `CopyJob.Execute.All`                                              |
| Cancel run                                            | [Cancel Item Job Instance](https://learn.microsoft.com/rest/api/fabric/core/job-scheduler/cancel-item-job-instance)                             | `CopyJob.Execute.All` or `Item.Execute.All`                           | `CopyJob.Execute.All`                                              |
| Run status / history                                  | [Get Item Job Instance](https://learn.microsoft.com/rest/api/fabric/core/job-scheduler/get-item-job-instance), List Item Job Instances          | `CopyJob.Read.All`/`ReadWrite.All` or `Item.Read.All`/`ReadWrite.All` | `CopyJob.ReadWrite.All`                                            |
| Show schedule                                         | [List Item Schedules](https://learn.microsoft.com/rest/api/fabric/core/job-scheduler/list-item-schedules)                                       | `CopyJob.Read.All`/`ReadWrite.All` or `Item.Read.All`/`ReadWrite.All` | `CopyJob.ReadWrite.All`                                            |
| **Create schedule**                                   | [Create Item Schedule](https://learn.microsoft.com/rest/api/fabric/core/job-scheduler/create-item-schedule)                                     | **`Item.Execute.All` and `Item.ReadWrite.All`** (generic only)        | Needs both generic scopes                                          |
| **Edit / pause schedule**                             | [Update Item Schedule](https://learn.microsoft.com/rest/api/fabric/core/job-scheduler/update-item-schedule) (`enabled: false` pauses)           | **`Item.Execute.All` and `Item.ReadWrite.All`** (generic only)        | Needs both generic scopes                                          |

## 4. Permissions to request

### 4.1 Fabric scopes (this ask, on `00000009`)

**Phase 1 (internal dogfood, PPE):** no schedules. The PRD dogfood scope is batch append, run now, status.

```
Workspace.Read.All, Lakehouse.Read.All, Warehouse.Read.All, Connection.ReadWrite.All, CopyJob.ReadWrite.All, CopyJob.Execute.All
```

**Phase 2 (private preview, schedules):** add the two generic scopes the Job Scheduler requires.

```
Workspace.Read.All, Lakehouse.Read.All, Warehouse.Read.All, Connection.ReadWrite.All, CopyJob.ReadWrite.All, CopyJob.Execute.All, Item.ReadWrite.All, Item.Execute.All
```

| Scope                                                | Decision                              | Reason                                                                                                                                                                                   |
| ---------------------------------------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Workspace.Read.All`                                 | Request                               | List workspaces and items. Already used by the current pane.                                                                                                                             |
| `Lakehouse.Read.All`                                 | Request                               | List Tables for non-schema lakehouses. Can be dropped if every lakehouse is read through the OneLake table API (4.2).                                                                    |
| `Connection.ReadWrite.All`                           | Request                               | Create or reuse the Cosmos DB connection. Re-check against the final OAuth contract (Feature 2269510).                                                                                   |
| `CopyJob.ReadWrite.All`                              | Request                               | Create, edit, and read Copy Jobs, job status, and schedules.                                                                                                                             |
| `CopyJob.Execute.All`                                | Request                               | Run and cancel Copy Jobs.                                                                                                                                                                |
| `Item.ReadWrite.All`, `Item.Execute.All`             | Phase 2 only                          | Create Item Schedule and Update Item Schedule accept only these generic scopes. Ask the Fabric API owners whether the specific `CopyJob.*` scopes will be accepted; if so, skip phase 2. |
| `Workspace.ReadWrite.All`                            | **Don't request** (the spec lists it) | We don't create or modify workspaces. Creating a Copy Job only needs `CopyJob.ReadWrite.All`.                                                                                            |
| `Warehouse.Read.All`                                 | Request (already in #2494042)         | Get Warehouse returns the warehouse's SQL endpoint, which a warehouse copy job source requires (`endPoint`). Found on 2026-12-01; this reverses the earlier "don't request".             |
| `Lakehouse.ReadWrite.All`, `Warehouse.ReadWrite.All` | Don't request                         | Fabric is the source. The Copy Job reads it with the connection's identity, not our token.                                                                                               |

Note: once phase 2 grants `Item.ReadWrite.All` and `Item.Execute.All`, the `CopyJob.*` scopes become redundant.
Keep requesting the specific scopes so phase 1 code doesn't change. Reviewers may prefer dropping them; either
works.

### 4.2 Needs outside this ask (other resources)

These use other token audiences. Preauthorization on `00000009` doesn't cover them.

| Need                                                                               | Resource / audience                                                                                                                   | Why                                                                                                                                                         | Action                                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source columns and types for the mapping step; tables in schema-enabled lakehouses | OneLake table API (`onelake.table.fabric.microsoft.com`), audience `https://storage.azure.com/` (Azure Storage, `user_impersonation`) | No Fabric REST API returns columns. Lakehouse List Tables returns HTTP 400 (`UnsupportedOperationForSchemasEnabledLakehouse`) on schema-enabled lakehouses. | Test whether `203f1145` can get a Storage token. It can't yet: on 2026-11-27, the request failed with AADSTS65002 for resource `e406a681-f3d4-42a8-90b6-c2b029497af1` (Azure Storage). Request preauthorization from the Azure Storage resource owner (not the Fabric shiproom). Warehouse items work with the OneLake table API (verified 2026-12-01: it listed `dbo.Medallion` with column types). |
| Warehouse views (PRD: "schema/table or view")                                      | SQL analytics endpoint (TDS)                                                                                                          | Views aren't Delta tables in OneLake, and the browser can't use TDS.                                                                                        | Drop views from MVP, or get a REST source-catalog API from DI.                                                                                                                                                                                                                                                                                                                                       |
| Cosmos DB v2 OAuth connection credential                                           | Defined by OAuth Feature 2269510 (expected end of September, not shipped)                                                             | The spec gates `ReverseEtlOAuthConnectionCreation` on it. The browser may need a Cosmos-audience token or an auth code to create the connection.            | Get the final contract: payload, delegated scopes, token audience, refresh behavior. Any new audience needs its own preauthorization.                                                                                                                                                                                                                                                                |
| Azure control plane / Cosmos data plane validation                                 | ARM and Cosmos tokens Data Explorer already acquires                                                                                  | Destination checks (container, partition key, network mode)                                                                                                 | None                                                                                                                                                                                                                                                                                                                                                                                                 |

### 4.3 Findings from the API checks (MSIT, 2026-11-30)

- A copy job definition built from the browser works: lakehouse table source (`LakehouseTable`, referenced by workspace and item ID with no saved lakehouse connection) and Cosmos DB destination (`CosmosDbSqlApiCollection`, connection type `CosmosDb`, `database`, `container`, `Upsert`). `updateDefinition` returned HTTP 200 and `getDefinition` returned it unchanged except for a generated activity ID.
- Choosing the Cosmos DB connection credential is the open design question. A run through a **Workspace identity** connection read all 69,557 source rows and then wrote 0 rows for over 10 minutes, because the workspace had no workspace identity. Each credential option has a cost:
  - **Workspace identity:** the workspace needs an identity, and that identity needs a Cosmos DB data-plane role on the account. The pane now checks the workspace before configuring the job.
  - **OAuth2 (the user's Microsoft Entra ID):** the preferred credential. The Fabric UI can create these. The REST API has an undocumented OAuth2 form, `{ "credentialType": "OAuth2", "useCallerIdentity": true }` (Fabric requires `useCallerIdentity` and only accepts `true`), but on 2026-12-02 it rejected the CosmosDB kind with `OAuthNotSupportedForConnection` ("Kind 'CosmosDB' is not allowed to be configured using OAuth tokens"), even though Supported Connection Types lists OAuth2 for it. Ask Fabric to enable caller-identity OAuth2 for CosmosDB (likely Feature 2269510). The pane already sends this request, so it works once Fabric allows it.
  - **Key:** not supported. Reverse ETL won't create key-based connections.
- Fabric returns Cosmos DB connection paths as JSON (`{"host":"https://<account>.documents.azure.com:443/"}`). Match the account by parsing out the host.
- A warehouse source, captured from a copy job configured in the Fabric UI (2026-12-01), is `DataWarehouseTable` with connection type `DataWarehouse`. Its `typeProperties` are `workspaceId`, `artifactId` and `endPoint` (the warehouse's SQL host from Get Warehouse), and `datasetSettings` hold `schema` and `table`. The Fabric UI also attaches the user's `Warehouse` OAuth2 connection. A run on 2026-12-02 without that connection (the source referenced only by workspace and item ID) read the warehouse table and failed only on the destination side (Cosmos DB 429), so the browser doesn't need to create or find a source connection, for lakehouses or warehouses.
- An end-to-end run through an OAuth2 connection wrote documents, then failed after about 4½ minutes with `UserErrorDataStoreServiceThrottling` (Cosmos DB 429, substatus 3200). The container had autoscale up to 1,000 RU/s, full indexing and 69,557 source rows. Account metrics for the run show 10,343 bulk (207) responses, 1,902 throttled (429) responses, and normalized RU at 100% for 6 minutes. The copy job writes as fast as it can and doesn't pace itself to the container's throughput, and the definition had `retry: 0`. Before starting a run, Data Explorer, which already knows the container's throughput, should warn when the estimated write cost far exceeds it, or offer a temporary scale-up. An upsert copy is safe to retry, so a nonzero retry policy is reasonable.

## 5. Ask content (draft)

File one ask per environment and phase ("FirstPartyApp Ask" work item type in `powerbi/Trident`). For PPE phase 1,
coordinate with the creator of #2494042 and update it: keep `Warehouse.Read.All` and add the scenario and API
details below.

| Field                                                                                 | Value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Title                                                                                 | `[PPE] Pre-authorize Cosmos DB Data Explorer (203f1145-856a-4232-83d4-a43568fba23d) on Power BI (00000009-0000-0000-c000-000000000000) for Reverse ETL Copy Job` (PROD: same with `[PROD]`)                                                                                                                                                                                                                                                                                                                                                                                                              |
| Type of first party app                                                               | Pre-Authorization                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| App ID to be changed                                                                  | `00000009-0000-0000-c000-000000000000`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| App to Preauthorize                                                                   | `203f1145-856a-4232-83d4-a43568fba23d`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Type of Permission                                                                    | Delegated                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Permissions today                                                                     | None                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Desired permissions                                                                   | Section 4.1, phase 1 (phase 2 in a follow-up ask)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Target Environment First Party                                                        | PPE, then PROD. Sovereign clouds out of scope for MVP (PRD: public network, same tenant).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Scenario overview                                                                     | Azure Cosmos DB Data Explorer (Azure Portal and cosmos.azure.com) adds "Copy data from OneLake": the user copies a Fabric Lakehouse/Warehouse table into an existing Cosmos DB container without leaving Azure portal. Data Explorer calls Fabric public REST APIs from the browser on behalf of the signed-in user to list workspaces and items, create or reuse a Cosmos DB connection, create a Copy Job, run it, and show status. All calls are user-initiated, same-tenant, and limited to items the user can access. Fabric remains the system of record for the Copy Job. Portal Feature 5594168. |
| API Calls                                                                             | Table in section 3 (method, path, scope)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Requests per second                                                                   | Per interactive user, from the browser. Setup: about 10-20 calls per wizard. Status polling at `Retry-After` intervals (around 60 s). Estimate under 1 RPS average, under 10 RPS peak during dogfood.                                                                                                                                                                                                                                                                                                                                                                                                    |
| Security Sign off                                                                     | PPE: Not Required. PROD: Yes, link the security review work item.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Service tree id, Engineering Manager, GEM aware, Communication Posted, ConversationID | Fill in                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Test Tenant                                                                           | Data Explorer test tenant used for validation (fill in)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

PROD asks must include proof of testing (link to the PPE validation work item) and proof of security review.

## 6. Security review checklist (required for PROD)

- Tokens are acquired per user with MSAL (silent first, user-initiated popup as fallback). No app-only access.
- Fabric tokens live in a memory-only MSAL cache; no Fabric access or refresh token is written to `localStorage`
  (PRD section 7).
- Fabric bearer tokens go only to `https://api.fabric.microsoft.com`. Pagination URLs are built client-side;
  `continuationUri` from responses is never followed. Fetch uses `redirect: "error"`.
- The account and tenant in the token response must match the Explorer session. Tenant mismatch fails before
  connection creation (same-tenant MVP).
- The Copy Job definition is built from typed inputs; unknown properties and unsupported mappings are rejected.
  No server trusts browser input, because there is no server.
- No credentials are handled by Data Explorer: runtime credentials stay in the Fabric connection.
- Telemetry never includes tokens, endpoints, table or column names, document values, or connection payloads.
- Feature flags (`ReverseEtlPortalEntryPoint` and the others in spec section 16, currently `feature.enableReverseEtl`)
  stay off by default until rollout is validated.

## 7. Plan and milestones

| #   | Step                                                                                                                                                                                                                                                                           | Exit criteria                                         |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| 0   | Confirm with the PRD owner that the browser-only (no BFF) design and the section 2 replacements are acceptable                                                                                                                                                                 | Agreed                                                |
| 1   | Test whether `203f1145` can get a token for `https://storage.azure.com/user_impersonation` (OneLake table API). It can't yet: on 2026-11-27, an MSAL token request for that scope failed with AADSTS65002 for resource `e406a681-f3d4-42a8-90b6-c2b029497af1` (Azure Storage). | Works, or a Storage preauthorization request is filed |
| 2   | Update #2494042 with phase 1 scopes and section 5 content; set **Pending**                                                                                                                                                                                                     | Approved in offline triage (Mon-Thu, around noon PT)  |
| 3   | Bring open questions to Fabric 1st Party App Changes office hours (Tuesdays 13:00-13:30 PT) or `pbiappown@microsoft.com`: schedule scopes, PPE validation approach                                                                                                             | Answers recorded here                                 |
| 4   | PPE deployment (Monday batch, completes within 24 hours)                                                                                                                                                                                                                       | Ask **Deployed**                                      |
| 5   | Validate in PPE: no AADSTS65002, each phase 1 API in section 3 succeeds. Record evidence in a test work item.                                                                                                                                                                  | Ask **Validated**                                     |
| 6   | Security review (section 6)                                                                                                                                                                                                                                                    | Review work item complete                             |
| 7   | PROD ask with proof of testing and security review                                                                                                                                                                                                                             | Approved                                              |
| 8   | PROD rollout: Mon test tenants, Tue 10%, Wed 25%, Thu 50%, Fri 100%, done the following Monday. Monitor token and Fabric 4xx/5xx; report rollback needs to `pbideplmt@microsoft.com`.                                                                                          | Ask **Validated**, then **Closed**                    |
| 9   | Phase 2 asks (PPE, then PROD) for schedule scopes, when schedules are implemented                                                                                                                                                                                              | Approved and validated                                |

Open questions:

- Will the Job Scheduler accept `CopyJob.ReadWrite.All` and `CopyJob.Execute.All` for schedule create/update, or
  are `Item.*` scopes the only option?
- How do we validate a PPE preauthorization when Data Explorer signs in against production Entra? #1733140 (PPE)
  and #1809074 (PROD) did this for the Cosmos Portal Extension client.
- What delegated scopes and token audience does the Cosmos DB v2 OAuth connection contract (2269510) require?

## 8. Code changes after approval

- Request each operation's scopes (for example `https://api.fabric.microsoft.com/CopyJob.Execute.All`) instead of
  only `Workspace.Read.All` in [FabricWorkspaces.ts](../src/Utils/FabricWorkspaces.ts). Entra returns a token with
  all preauthorized scopes for the resource, so one token can serve the whole flow.
- Move Fabric token acquisition to a separate MSAL instance with an in-memory cache.
- Map `AADSTS65002` to "Reverse ETL is not yet enabled in this environment" instead of a raw error.
