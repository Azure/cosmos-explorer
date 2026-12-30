# Reverse ETL: Copy data from Fabric OneLake, UX design

Status: v1 implemented on branch `users/languy/reverse-etl` (2026-12-16), not yet tried in a running Explorer; see
section 11. Owner: Data Explorer team.

Scope: the Data Explorer UI that creates and manages Fabric Copy Jobs copying a OneLake table into the selected
Azure Cosmos DB container. APIs, permissions and the credential decision are in
[reverse-etl-fabric-fpa-plan.md](./reverse-etl-fabric-fpa-plan.md). This document starts from the team's Loop
"Design doc" (UI, Workflow, Persistency, Other) and records the review changes and the decisions made since.

## 1. Summary

- **Entry points:** container context menu and the Home card, "Copy data from Fabric OneLake". The Home card asks
  for the destination database and container before opening the management tab.
- **Management tab:** lists every copy job that writes to this container, whoever created it. Fabric is the system
  of record.
- **Create pane:** a right-side pane with one step at a time, with Back, Next and Cancel. Not one long form, not a
  full-page wizard.
- **Eligibility first:** workspaces where the copy can't be set up are shown disabled, with the reason, before the
  user picks anything.
- **Recovery:** creation is a reconcile, not a replay. Every operation checks the current state before acting, so
  resuming repeats nothing that already succeeded. See section 5.
- **Run status polling:** status is read when the tab opens and on Refresh. After a run reaches In Progress, its
  row is refreshed every 30 seconds until the run finishes.
- **Scheduling:** in the spec, but in a later phase. v1 adds extension points only. See section 6.
- **API checks pane:** the internal prototype pane stays, for testing Fabric APIs. See section 7.

## 2. Review of the Loop design

| Loop design                                                                     | Change                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Right pane, workflow performed vertically                                       | Keep the pane, but show one step at a time. The flow has dependent pickers, privileged writes and long-running operations; a single scrolling form shows controls before their prerequisites exist and makes failures hard to locate.                                                                                                                                                                                |
| Input the 2 test tokens as the first step                                       | Not a step. Test tokens stay in the internal API checks pane (section 7). The production flow acquires tokens silently and only prompts when interactive sign-in is required.                                                                                                                                                                                                                                        |
| If a connection exists, check whether it can write to the container             | A connection holds no permission of its own: with workspace identity, Fabric authenticates as the identity of the workspace that runs the job. Always check the selected workspace's identity on the container, whether or not a connection exists.                                                                                                                                                                  |
| Reuse any connection to the account                                             | Reuse only a connection created for the same account **and** workspace. Fabric warns that workspace identity connections reused in other workspaces "might not work" ([considerations and limitations](https://learn.microsoft.com/fabric/security/workspace-identity-authenticate#considerations-and-limitations)). Today [isConnectionForAccount](../src/Utils/ReverseEtlApi.ts) matches on the account host only. |
| Ask the user to choose User OAuth2 or Workspace Identity; OAuth2 stops the flow | No choice in v1. Workspace identity is the only credential that works for Cosmos DB connections today (`OAuthNotSupportedForConnection`). Add the choice when OAuth2 ships.                                                                                                                                                                                                                                          |
| Confirm before each of: create identity, grant RBAC, create connection          | One confirmation: Review lists every change; Create confirms them all.                                                                                                                                                                                                                                                                                                                                               |
| Missing permissions discovered while walking the flow                           | Check eligibility up front and disable workspaces that can't work, with the reason (section 4.1), so the user doesn't spend time on a flow that can't finish.                                                                                                                                                                                                                                                        |
| Close the pane and the job appears in the tab                                   | Close only after creation (and the run request, when chosen) is accepted. On failure, keep the pane open on the failed operation with Retry.                                                                                                                                                                                                                                                                         |
| State of the workflow is persisted                                              | Define what is persisted, when, and how resume works (section 5).                                                                                                                                                                                                                                                                                                                                                    |
| Prevent duplicate jobs (same source, same destination)                          | Block, on the source step and again just before creating the job, because another tab or user may have created one in between.                                                                                                                                                                                                                                                                                       |

## 3. Management tab

Opened from the container context menu or the Home card. One tab per container.

### 3.1 Which jobs are listed

Every copy job whose definition writes to this container, including jobs created in the Fabric UI:

1. List the workspaces the user can access; in each, List Items with `type=CopyJob`. Requests run in parallel, with
   a cap on concurrent requests.
2. Get each copy job's definition, and keep the jobs with an activity whose destination is this database and
   container, through a Cosmos DB connection whose host is this account.
3. Cache the result for the session. Refresh repeats the scan. List Connections is limited to 50 calls per minute,
   so it's called once per scan and cached.

No cap on the number of workspaces: rows appear as they are found, with a progress indicator until the scan ends.

Cases the scan can't settle:

- **The destination connection isn't visible to the user** (List Connections only returns connections the caller
  has permission for), so the account can't be confirmed. The definition has the database and container names and
  the connection ID, but not its name or the account endpoint. Since Get Connection also requires connection
  permission, the name can't be resolved for an inaccessible connection. If database and container names match, the
  job is listed with a "Destination account can't be confirmed" error in its Connection cell. The error asks the user
  to request access; the Manage connections link below the table opens Fabric's connections list to find and share it.
  Only Open in Fabric is available for the row; Run, Cancel and Delete are hidden. These rows aren't counted as
  duplicates.
- **Get Copy Job Definition returns 202.** Fabric doesn't expose `Location` to the browser, so the definition can't
  be read ([getCopyJobDefinition](../src/Utils/ReverseEtlApi.ts)). The job is skipped, and a note under the table
  says "N copy jobs couldn't be checked", with **Retry**.

### 3.2 Table

Columns:

- CopyJob (link: open in Fabric)
- Workspace
- Source: item / schema.table
- Connection: **Name** (link to Fabric connections), **Authentication** (for example, Workspace identity), and
  **Your access** (the signed-in user's connection role, for example Owner or User). Fields Fabric doesn't return are omitted.
- Last run: separate **Status**, **Start**, **End**, and **Duration** lines (for example, `1 min 44s`).
  Runs without an end time omit **End** and **Duration**; jobs without a run show **Never run** as their status.

Row actions (overflow menu): Run now, Cancel run, Open in Fabric, Delete. When the destination account is
unconfirmed, only Open in Fabric is available; running, cancelling and deleting the job are hidden because the
destination can't be verified. No in-app editing in v1; changes go through Open in Fabric.

Toolbar: **New copy job**, **Refresh**.

Banner above the table, when this browser has an unfinished draft for this container (section 5.4):

> Copy job setup wasn't finished: _sales-lakehouse / dbo.orders_, stopped at _Review_. [Resume] [Discard]

Empty state (no jobs): the pane opens automatically, as in the Loop design; on the draft if there is one.

### 3.3 Refresh and run status polling

Status is read when the tab opens and when the user selects **Refresh**. After **Run now**, the row immediately
shows Queued instead of a separate loading indicator. Queued and Not Started runs are refreshed every second.
In Progress runs are refreshed every 30 seconds until the run finishes, including jobs already In Progress when
the tab opens. Completed, Failed and Cancelled runs aren't polled. After **Cancel run**, only that job's row is
re-read once. If Fabric doesn't expose a new instance within a minute, the error offers **Try again**, which
refreshes the run status without submitting another run.

### 3.4 Delete

Delete always deletes the copy job. Before confirming, Data Explorer looks for other copy jobs (from the scan in
3.1, across the job's workspace) that still need the shared prerequisites:

- **Connection:** another copy job uses it.
- **Container access for the workspace identity:** another copy job in the same workspace writes to this container.

The confirmation dialog then offers, for each prerequisite no other copy job needs, an unchecked option:

- Also delete connection _name_. Shown only when the user can delete it (connection Owner).
- Also remove workspace _name_'s identity access to this container. Removes only the container-scoped role
  assignment Data Explorer grants, never one at database or account scope. Shown only when the user can delete role
  assignments on the account.

Both options warn that Data Explorer only checks copy jobs: pipelines, dataflows or shortcuts may also use them.
The workspace identity itself is never deleted.

### 3.5 Connections

Data Explorer doesn't list or delete connections in the tab. Fabric already provides this under Settings >
**Manage connections and gateways**: list, search, settings, sharing (User, User with resharing, Owner) and delete
([data source management](https://learn.microsoft.com/fabric/data-factory/data-source-management)). Duplicating it
would also mean duplicating sharing, which Data Explorer has no other reason to build. Instead:

- The table shows each job's connection when it is visible to the user. For an inaccessible connection, the name
  can't be retrieved; the row explains that the name and destination account are unconfirmed.
- Delete cleans up a connection no copy job uses any more (3.4), which covers the connections Data Explorer creates.
- A right-aligned **Manage connections in Fabric** link below the table opens the Fabric connections list.

Connections Data Explorer creates:

- **Name:** `Cosmos DB {account} · {workspace} · {user}`, where `{user}` is the signed-in user's sign-in name from
  the Fabric token, so connections created by different users don't collide (Fabric allows up to 200 characters).
  If the token has no sign-in name, the `· {user}` part is omitted.
- **Reuse:** a visible connection to this account that uses workspace identity and is named
  `Cosmos DB {account} · {workspace}`, with or without a user suffix, is reused. The user's own connection is
  preferred over one a teammate shared.
- **Sharing:** reuse one connection per account and workspace where practical. The connection owner can grant
  eligible teammates the **User** role in Fabric; workspace membership alone does not grant connection access.
- **Not visible to this user:** a connection is visible only to the people it's shared with, so a teammate's
  connection for the same account and workspace isn't found. Data Explorer creates the user's own connection, whose
  name includes the user. Connections aren't shared automatically.

## 4. Create pane

Width 560 to 640 px (the panel default is 440 px). Footer: primary action, Back, Cancel. A compact step indicator at
the top. New UI uses Fluent UI v9 and is built as a screen registry driven by a state machine, as in the existing
container copy flow ([useCopyJobNavigation.ts](../src/Explorer/ContainerCopy/CreateCopyJob/Utils/useCopyJobNavigation.ts),
[useCreateCopyJobScreensList.tsx](../src/Explorer/ContainerCopy/CreateCopyJob/Utils/useCreateCopyJobScreensList.tsx)),
so steps can be inserted later (section 6).

Steps: Source, Job, Review, then Progress. Destination access has no step of its own: eligibility is checked on
Source, and the changes it needs are listed on Review.

### 4.1 Source, with eligibility checks

When the pane opens, Data Explorer checks in parallel:

- Per workspace: the user's role, and whether the workspace has an identity (Get Workspace).
- The account's Cosmos DB role assignments (one ARM list call), to see which workspace identities can already write
  to this container.
- Whether the user can create role assignments on the account.

The workspace picker lists all workspaces. A workspace where the copy can't be set up is disabled, with the reason
under its name:

| Condition                                                                             | Note shown                                                                           |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Personal workspace (My workspace)                                                     | My workspace can't have a workspace identity.                                        |
| User is Viewer                                                                        | You need the Contributor role or higher to create a copy job.                        |
| No workspace identity, and the user isn't Admin                                       | No workspace identity. A workspace Admin needs to create one.                        |
| The identity can't write to the container, and the user can't create role assignments | The workspace identity can't write to this container, and you can't grant it access. |

Why My workspace is disabled: Fabric doesn't allow a workspace identity in My workspace
([workspace identity](https://learn.microsoft.com/fabric/security/workspace-identity#create-and-manage-a-workspace-identity)),
and v1 copy jobs write with the workspace identity. Fabric doesn't state its reason. The likely one: My workspace
belongs to a single user and has no other Admins, so its identity would be an unmanaged personal service principal
that keeps running after its owner leaves. The preview Fabric managed identity can exist in My workspace, but it
can't be used as a connection's authentication method, so it doesn't help here. My workspace could become usable
with OAuth2 connections (section 2), which don't need a workspace identity.

Workspaces still being checked show a spinner and can't be picked yet. Then Lakehouse or Warehouse, then schema and
table, as cascading pickers on the same step.

Duplicate check when a table is picked: if a job with the same workspace, item, schema and table already writes to
this container, show it with Open and Run now, and disable Next.

### 4.2 Job

- Name, prefilled (for example `cosmos-{container}-{table}`), validated against the workspace's items. Fabric
  rejects a second item with the same name (`ItemDisplayNameAlreadyInUse`).
- Run after creation (on by default).

### 4.3 Review

Summary sections: source, destination, changes that will be made (create the workspace identity, grant Cosmos DB
Built-in Data Contributor on the container, create the connection; only those needed), job settings. The primary
button says what happens: **Create** or **Create and run**. This is the single confirmation for all changes.

### 4.4 Progress and result

The pane stays open and lists the operations in order. Each row has a status icon:

| Icon                     | Meaning                                     |
| ------------------------ | ------------------------------------------- |
| Empty circle             | Pending                                     |
| Spinner                  | In progress                                 |
| Filled circle with check | Done, or already in place (with that label) |
| Error icon               | Failed, with the error and request ID       |

Operations:

1. Create workspace identity
2. Grant access to the container
3. Create connection
4. Create copy job (with its definition, see 5.2)
5. Start run (when chosen)

On failure the list stops at the failed operation and offers **Retry** (runs the reconcile again) and **Close**
(keeps the draft, section 5). On success: **View job** (selects the row in the tab) and **Done**. Run progress is
tracked in the tab.

Cancel is disabled while an operation is in flight. Closing the pane or browser then can't stop the operation on the
server; the next open reconciles.

## 5. Interruption and recovery

### 5.1 What can interrupt creation

- The user closes the pane, the tab, or the browser; the portal navigates away.
- The token expires, or the session needs interactive sign-in.
- Network failure, throttling, or a Fabric or ARM error.
- A long-running operation outlives the page: identity provisioning, a 202 Create Copy Job.
- Someone else changes state in between: removes the role, deletes the connection or the job.

### 5.2 Create the job with its definition

Create Copy Job accepts the definition in the same request
([Create Copy Job](https://learn.microsoft.com/rest/api/fabric/copyjob/items/create-copy-job)). The job is never left
existing without a definition, so there is no "setup incomplete" job to finish. The only job state left unfinished
is "created, never run", which the row shows as **Never run** with Run now.

Verified 2026-12-16 with the API checks pane: "Create test copy job with definition" created the job in one request,
and Get Copy Job Definition returned the source table and destination container that were sent.

### 5.3 Reconcile, don't replay

Every operation is written as check, then act only if needed:

| Operation          | Check before acting                                                  | Safe to repeat because                                                                        |
| ------------------ | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Workspace identity | Get Workspace: identity present, or provisioning                     | Provisioning is skipped when present; a pending identity is polled until ready                |
| Container access   | ARM `sqlRoleAssignments` for the identity on the container           | Granting is skipped when a write role exists                                                  |
| Connection         | List Connections: a visible one for this account and workspace (3.5) | An existing match is reused                                                                   |
| Create copy job    | `copyJobId` in the draft, else a job with the draft's name           | The job is adopted, after checking its definition; Fabric rejects a second job named the same |
| Start run          | List Item Job Instances: any run of this job                         | A second run is not started                                                                   |

Polling a long-running operation the user started (identity provisioning, a 202 create) is part of finishing that
operation, not status polling, and stops when it completes.

Resuming never creates a second identity, role assignment, connection or job, and never starts a second run.
Completed shared prerequisites are never rolled back.

### 5.4 Where the state lives

1. **Fabric (authoritative).** Once created, the job is in the tab from any browser (section 3.1).
2. **Local draft.** Before the job exists, only this browser has the user's selections. The draft is saved to
   `localStorage`, keyed by the container's ARM ID, after each step and before each operation:

```ts
interface CopyJobDraftV1 {
  version: 1;
  destination: { accountId: string; databaseId: string; containerId: string };
  source?: { workspaceId: string; itemId: string; itemType: "Lakehouse" | "Warehouse"; schema: string; table: string };
  job?: { displayName: string; runAfterCreation: boolean };
  copyJobId?: string; // set as soon as Fabric returns it
  step: "source" | "job" | "review" | "progress";
  updatedAt: string;
}
```

IDs and names only: no tokens, no credentials, no row data. One draft per container; drafts older than 7 days are
discarded. The draft is deleted once the job is created and, when chosen, the run is accepted.

A job whose create response was lost (202 without a readable `Location`) is found by the draft's name, which is
unique in the workspace. No marker in the description is needed: the tab finds jobs by their definitions (3.1).

### 5.5 How the user resumes

Resume sits next to New, not instead of it: replacing New would block creating a different job until the draft is
discarded.

| Situation when the tab opens | What the user sees                                                                                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Draft, no job yet            | Banner: Resume, Discard. New copy job asks: "Resume the unfinished setup, or start over?" Start over discards the draft. |
| Job created, never run       | The row shows **Never run** with Run now.                                                                                |
| No jobs, draft exists        | The pane opens on the draft.                                                                                             |

Resume opens the pane with the selections restored, then:

1. Re-acquires tokens silently; prompts only if interaction is required.
2. Reruns the eligibility and duplicate checks, and checks the workspace, item and table still exist. Goes back to
   the first step that's no longer valid, with what changed (for example "The table dbo.orders no longer exists in
   sales-lakehouse").
3. If everything is still valid, opens on Review, or on Progress if the draft has a `copyJobId`, with completed
   operations shown as already in place.

Discard deletes the local draft only.

## 6. Scheduling (later phase)

In the spec, not in v1. v1 shows no schedule controls, disabled or otherwise. Extension points:

- Model execution apart from the definition: `runAfterCreation` in v1; a later `schedule?: CopyJobSchedule` in the
  draft (version 2). A v1 draft has no `schedule`, which means not scheduled, so v1 drafts keep loading.
- Schedules use the Job Scheduler APIs (Create, Update, List Item Schedules), not the copy job definition. Load and
  save them independently.
- Add a Schedule step between Job and Review through the screen registry. Review gains a Schedule section; the
  primary button becomes **Create and schedule** when a schedule is set.
- Reconcile gains one operation after creating the job: the schedule exists and matches.
- Tab: a Trigger column (Manual, Every day at 02:00, Paused) and row actions Add schedule, Edit schedule, Pause or
  resume schedule. Editing a schedule opens the pane directly on the Schedule step.
- Create and Update Item Schedule need `Item.Execute.All` and `Item.ReadWrite.All`
  ([FPA plan, section 3](./reverse-etl-fabric-fpa-plan.md#3-api-inventory-and-required-delegated-scopes)).

## 7. API checks pane

The internal pane ([ReverseEtlPanel.tsx](../src/Explorer/Panes/ReverseEtlPanel.tsx),
[ReverseEtlApiChecks.tsx](../src/Explorer/Panes/ReverseEtlApiChecks.tsx)) stays for now, next to the production UI,
to test Fabric and OneLake APIs with test tokens. It will be removed once the production UI ships: its strings
aren't localized, and its tests are only quick smoke tests.

## 8. Decisions

| #   | Decision                                                                                                                               |
| --- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Create the copy job with its definition in one request; verified with the API checks pane (5.2).                                       |
| 2   | The tab lists every copy job writing to this container, including jobs created in Fabric (3.1).                                        |
| 3   | Scan all workspaces the user can access, in parallel, cached for the session (3.1).                                                    |
| 4   | One local draft per container, discarded after 7 days (5.4).                                                                           |
| 5   | Resume banner next to New; New asks whether to resume or start over (5.5).                                                             |
| 6   | One confirmation on Review; progress rows with pending, spinner, done and failed icons (4.3, 4.4).                                     |
| 7   | Block ineligible workspaces up front: shown disabled, with the reason (4.1).                                                           |
| 8   | One connection per account and workspace (section 2).                                                                                  |
| 9   | Block duplicates: same workspace, item, schema, table and container (4.1).                                                             |
| 10  | Run after creation on by default (4.2).                                                                                                |
| 11  | Delete removes the job; offers to delete the connection and remove the identity's container access when no other job needs them (3.4). |
| 12  | No in-app editing in v1 (3.2).                                                                                                         |
| 13  | Refresh button; poll In Progress runs every 30 seconds (3.3).                                                                          |
| 14  | Keep the API checks pane (section 7).                                                                                                  |
| 15  | No connection manager in the tab: link to Fabric's Manage connections and gateways, and clean up on delete (3.5).                      |
| 16  | Jobs whose connection the user can't see show a "Destination account can't be confirmed" error in their Connection cell (3.1).         |
| 17  | Jobs whose definition can't be read are skipped, with a count and Retry (3.1).                                                         |
| 18  | Reuse a visible connection; otherwise create one named after the user; don't share automatically (3.5).                                |
| 19  | Connection name `Cosmos DB {account} · {workspace} · {user}` (3.5).                                                                    |
| 20  | No cap on the workspace scan; rows appear progressively; List Connections cached (3.1).                                                |

## 9. Open questions

- Copy jobs with a workspace identity Cosmos DB connection work: verified copying schema-enabled lakehouse tables
  and warehouse tables into a container. But Fabric's documentation lists only OneLake shortcuts, pipelines, semantic
  models and Dataflows Gen2 as items that support workspace identity connections, and says others "might not work"
  ([considerations and limitations](https://learn.microsoft.com/fabric/security/workspace-identity-authenticate#considerations-and-limitations)).
  Ask the Data Factory team to confirm copy jobs are a supported scenario, not just one that works today, and to add
  them to that list, so customer issues can be escalated and the docs can be linked from the UI.
- Does Fabric require connection names to be unique (3.5)? Check with the API checks pane.
- Scan cost with many workspaces and copy jobs (3.1): measure on a large tenant.
- Which identity reads the source for runs no user starts (scheduling phase).

## 10. Work items (implementation, `/lead` run started 2026-12-16 12:40 UTC)

Approved by the operator on 2026-12-16 ("approve and use reverse etl ux design"), with the recommended options for
D1 to D3. Done notes are recorded under each item.

Run decisions:

- **D1 (operator):** in dev builds, the tab shows a **Set test tokens** link that opens the API checks pane, because
  token acquisition fails with AADSTS65002 until preauthorization lands.
- **D2 (operator):** context menu: a new **Copy data from Fabric OneLake** entry opens the tab; the current
  **Reverse ETL** entry is renamed **Reverse ETL API checks**. Both stay behind the `enableReverseEtl` flag.
- **D3 (operator):** drafts are stored with `AppStatePersistenceUtility`, under a new component name, keyed by
  account, database and container.
- **D4 (operator, 2026-12-16):** no connection-name suffix logic ("no, since we can later have multiple mappings").
  The parked part of WI-5 is dropped: a visible connection with the expected name is reused; otherwise one is
  created, and a Fabric rejection fails the connection operation.
- **D5 (operator, 2026-12-16):** copy jobs Data Explorer creates get the description "Created by Azure Cosmos DB Data
  Explorer." (wired in WI-7).
- **D6 (operator, 2026-12-16):** the whole feature stays behind the `enableReverseEtl` feature flag, like the API
  checks pane: no entry point, tab or pane is reachable without it.
- **D7 (operator, 2026-12-16):** WI-6 strings approved: tab title "OneLake copy jobs"; "Checking workspaces:
  {{scanned}} of {{total}}"; "No copy jobs write to this container yet."; last run "{{status}} · {{start}} –
  {{end}}" or "Never run"; unconfirmed group "You don't have access to the connection these copy jobs use, so the
  destination account can't be confirmed."; "{{count}} copy jobs couldn't be checked." and "{{count}} workspaces
  couldn't be checked." with Retry; `reverseEtl.title` becomes "Reverse ETL API checks".
- **D8 (operator, 2026-12-16):** Fabric links: copy job `https://app.fabric.microsoft.com/groups/{workspaceId}/copyjobs/{itemId}`,
  Manage connections `https://app.fabric.microsoft.com/groups/me/gateways`.
- **D9 (operator, 2026-12-16, "yes"):** WI-7 to WI-9 strings approved as proposed in chat: pane title "New copy job";
  steps "Source", "Job", "Review", "Create"; the four disabled reasons from section 4.1 plus "This workspace couldn't
  be checked: {{message}}"; duplicate "A copy job already copies this table into this container: {{name}}.";
  "Copy job name", "Run after creation", "A copy job named {{name}} already exists in this workspace."; Review
  headings "Source", "Destination", "Changes", "Job", "{{database}} / {{container}}", the change lines "Create a
  workspace identity for {{workspace}}", "Grant Cosmos DB Built-in Data Contributor on this container to the
  workspace identity", "Create connection {{name}}" and "No changes needed", "Runs after creation" / "Doesn't run
  after creation", "Create" / "Create and run"; progress rows from section 4.4 with "Already in place" and "Not
  requested"; "View job"; "Another copy job named {{name}} already exists in this workspace."; resume banner
  "Copy job setup wasn't finished: {{item}} / {{table}}, stopped at {{step}}.", prompt "Resume the unfinished
  setup, or start over?" with "Resume" / "Start over", and "The table {{table}} no longer exists in {{item}}.",
  "{{item}} is no longer available.", "The workspace {{workspace}} is no longer available.", "This workspace can no
  longer be used: {{reason}}"; delete dialog "Delete copy job", "Delete the copy job {{name}} from Fabric? This
  can't be undone.", the two options from section 3.4 and "Data Explorer only checks copy jobs. Pipelines,
  dataflows or shortcuts may also use this connection or access."
- **D10 (operator, 2026-12-16, "yes"):** the duplicate check just before Create rescans only the selected
  workspace's copy jobs (a full rescan is too slow for a click).

Order: WI-1, then WI-2 to WI-5 in parallel (new files, no UI strings), then WI-6 to WI-9 in sequence (they share
`Resources.json`). New files are added to `tsconfig.strict.json` by the leader at commit time.

| WI  | Goal                                                                             | Depends on | Model | Status |
| --- | -------------------------------------------------------------------------------- | ---------- | ----- | ------ |
| 1   | Low-level API helpers the other items need (Fabric, OneLake, ARM)                | none       | astra | Done   |
| 2   | Scan: find every copy job that writes to the container                           | 1          | astra | Done   |
| 3   | Eligibility: say up front why a workspace can't be used                          | 1          | astra | Done   |
| 4   | Draft store: keep an unfinished setup in this browser so it can be resumed       | none       | terra | Done   |
| 5   | Create flow: run the five create operations, each checking state before acting   | 1          | astra | Done   |
| 6   | Management tab: the "OneLake copy jobs" tab and its context menu entry           | 2          | astra | Done   |
| 7   | Create pane: the Source, Job, Review and Create steps                            | 3, 4, 5, 6 | astra | Done   |
| 8   | Resume: banner, "resume or start over", auto-open, re-checking a resumed draft   | 4, 6, 7    | terra | Done   |
| 9   | Delete: delete a job, optionally cleaning up its connection and container access | 1, 2, 6    | astra | Done   |

### WI-1 API additions (astra)

Files: `src/Utils/FabricWorkspaces.ts`, `src/Utils/ReverseEtlApi.ts`, `src/Utils/ReverseEtlCosmosAccess.ts` and
their tests.

```ts
// FabricWorkspaces.ts
export type WorkspaceRole = "Admin" | "Member" | "Contributor" | "Viewer";
export interface FabricWorkspace {
  id: string;
  displayName: string;
  type?: string; // "Personal" for My workspace
}
// Adds ?roles=a,b when roles is given; default unchanged.
export const listFabricWorkspaces = (token: string, signal: AbortSignal, roles?: WorkspaceRole[]) =>
  Promise<FabricWorkspace[]>;

// ReverseEtlApi.ts
export interface FabricConnection {
  id;
  displayName;
  type;
  path?;
  credentialType?;
  myRole?: string;
} // adds myRole
export class DefinitionPendingError extends Error {} // thrown by getCopyJobDefinition on 202, same message as today
export interface CopyJobActivitySummary {
  schema?: string;
  table: string;
  containerId: string;
}
export interface CopyJobContentSummary {
  sourceType?: string; // properties.source.connectionSettings.type, e.g. "Lakehouse" | "DataWarehouse"
  sourceWorkspaceId?: string;
  sourceItemId?: string; // typeProperties.artifactId
  destinationType?: string; // properties.destination.connectionSettings.type, e.g. "CosmosDb"
  destinationConnectionId?: string; // externalReferences.connection
  databaseId?: string;
  activities: CopyJobActivitySummary[]; // only activities with a table and a container
}
export const parseCopyJobContent = (json: string) => CopyJobContentSummary | undefined; // undefined if not JSON
// createCopyJob options gain description?: string (default unchanged).

// ReverseEtlCosmosAccess.ts
// GET {account}/providers/Microsoft.Authorization/permissions?api-version=2022-04-01; wildcard-aware.
export const getRoleAssignmentPermissions = (accountId: string, signal: AbortSignal) =>
  Promise<{ canCreate: boolean; canDelete: boolean }>; // sqlRoleAssignments/write, sqlRoleAssignments/delete
// Principal IDs whose role assignments give write access (requiredDataActions) covering the container.
export const listContainerWriters = (accountId, databaseId, containerId, signal) => Promise<Set<string>>; // lower-case IDs
// Deletes only Built-in Data Contributor assignments scoped exactly to the container; returns how many.
export const removeContainerAccess = (accountId, principalId, databaseId, containerId, signal) => Promise<number>;
```

> **Done (2026-12-16), commit `4b01b70a` (format: `15b69063`):** added the WI-1 interfaces as specified. Decision
> (advisor review, claude-opus-5.5, 80%): `removeContainerAccess` compares the database and container part of the
> scope exactly (Cosmos DB ids are case-sensitive), the account prefix and role definition case-insensitively.
> Left as is, noted for a follow-up: the pre-existing `coversContainer` (used by `listContainerWriters`) compares
> case-insensitively, so it can over-report a writer on a container whose name differs only by case (read-only).
> Tests: 14 added across the three adjacent test files.

### WI-2 Copy job scan (astra)

File: `src/Explorer/ReverseEtl/copyJobScan.ts` (+ test). No UI strings.

```ts
export interface ContainerTarget {
  accountId: string;
  documentEndpoint: string;
  databaseId: string;
  containerId: string;
}
export interface CopyJobRow {
  workspace: FabricWorkspace;
  job: FabricItem;
  summary: CopyJobContentSummary;
  activity: CopyJobActivitySummary; // the first activity writing to this container
  connection?: FabricConnection; // undefined when not visible to the user
}
export type CopyJobScanEvent =
  | { kind: "match"; row: CopyJobRow }
  | { kind: "unconfirmed"; row: CopyJobRow } // connection not visible; database and container match
  | { kind: "unreadable"; workspace: FabricWorkspace; job: FabricItem } // definition 202 or a Fabric error
  | { kind: "workspaceFailed"; workspace: FabricWorkspace; error: unknown }
  | { kind: "progress"; scanned: number; total: number }; // workspaces
export const scanCopyJobs = (
  token: string,
  target: ContainerTarget,
  onEvent: (event: CopyJobScanEvent) => void,
  signal: AbortSignal,
  concurrency?: number, // default 4
) => Promise<void>; // rejects on FabricAuthenticationRequiredError or abort; List Connections called once
export const findDuplicate = (
  rows: CopyJobRow[],
  source: { workspaceId: string; itemId: string; schema?: string; table: string },
) => CopyJobRow | undefined; // matched rows only
```

> **Done (2026-12-16), commit `cffc9535` (format: `81603752`; shared `ContainerTarget` type: `10e7c24a`):** scan and
> `findDuplicate` as specified, plus `CopyJobRow.sourceItem?: FabricItem`, filled from the workspace's item list
> when the source is in the same workspace, for the tab's Source column (leader, 95%). Advisor review
> (claude-opus-5.5): approved, 88%. Tests: 7 in `copyJobScan.test.ts`.

### WI-3 Workspace eligibility (astra)

File: `src/Explorer/ReverseEtl/workspaceEligibility.ts` (+ test). No UI strings.

```ts
export type IneligibleReason = "personal" | "viewer" | "noIdentityNotAdmin" | "cannotGrantAccess";
export type WorkspaceAccess = "admin" | "contributor" | "viewer"; // contributor = Member or Contributor
export interface WorkspaceEligibility {
  workspace: FabricWorkspace;
  access: WorkspaceAccess;
  identity?: WorkspaceIdentity;
  identityCanWrite: boolean;
  reason?: IneligibleReason; // undefined = eligible
}
// Pure, checks in this order: personal, viewer, no identity and not admin, identity can't write and can't grant.
export const evaluateWorkspace = (input: {
  workspace: FabricWorkspace;
  access: WorkspaceAccess;
  identity?: WorkspaceIdentity;
  identityCanWrite: boolean;
  canCreateRoleAssignments: boolean;
}) => IneligibleReason | undefined;
export const loadEligibility = (
  token: string,
  target: ContainerTarget,
  onResult: (result: WorkspaceEligibility) => void,
  signal: AbortSignal,
  concurrency?: number,
) => Promise<void>; // three List Workspaces calls (all; Admin; Admin,Member,Contributor), Get Workspace per
// workspace that isn't personal or viewer, listContainerWriters and getRoleAssignmentPermissions once each.
```

> **Done (2026-12-16), commit `0e9f3ab8`:** as specified, plus `WorkspaceEligibility.error?: unknown` for a
> workspace whose identity couldn't be read, so one failing workspace doesn't block the others (leader, 90%).
> Advisor review (claude-opus-5.5): approved, 85%; for WI-7: treat `error` as not selectable (not only `reason`).
> Tests: 7 in `workspaceEligibility.test.ts`.

### WI-4 Draft store (terra)

Files: `src/Explorer/ReverseEtl/copyJobDraft.ts` (+ test), new `AppStateComponentNames.ReverseEtlCopyJobDraft`.

```ts
export interface CopyJobDraftV1 {
  version: 1;
  destination: { accountId: string; databaseId: string; containerId: string };
  source?: {
    workspaceId: string; workspaceName: string; itemId: string; itemName: string;
    itemType: "Lakehouse" | "Warehouse"; schema: string; table: string;
  };
  job?: { displayName: string; runAfterCreation: boolean };
  copyJobId?: string;
  step: "source" | "job" | "review" | "progress";
  updatedAt: string; // ISO
}
export type CopyJobDraftInput = Omit<CopyJobDraftV1, "version" | "updatedAt">;
export const loadDraft = (destination: CopyJobDraftV1["destination"]) => CopyJobDraftV1 | undefined;
// undefined when missing, another version, or older than 7 days (then deleted)
export const saveDraft = (draft: CopyJobDraftInput) => void; // sets version and updatedAt
export const discardDraft = (destination: CopyJobDraftV1["destination"]) => void;
```

> **Done (2026-12-16), commit `de3f7c1d`:** `copyJobDraft.ts` as specified and
> `AppStateComponentNames.ReverseEtlCopyJobDraft` (D3, operator). Not added to `tsconfig.strict.json`: it imports
> `AppStatePersistenceUtility`, which isn't strict-clean (leader, 95%). Tests: 8 in `copyJobDraft.test.ts`.

### WI-5 Create flow logic (astra)

File: `src/Explorer/ReverseEtl/createCopyJobFlow.ts` (+ test). No UI strings.

```ts
export type CreateOperationId = "identity" | "access" | "connection" | "copyJob" | "run";
export type OperationState = "pending" | "running" | "done" | "alreadyDone" | "skipped" | "failed";
export interface OperationStatus {
  id: CreateOperationId;
  state: OperationState;
  error?: unknown;
}
export interface CreateCopyJobInput {
  target: ContainerTarget;
  accountName: string;
  workspace: FabricWorkspace;
  sourceItem: { id: string; type: "Lakehouse" | "Warehouse" };
  table: OneLakeTable;
  displayName: string;
  runAfterCreation: boolean;
  copyJobId?: string; // from the draft
}
export const connectionName = (accountName: string, workspaceName: string) => string; // "Cosmos DB {a} · {w}", ≤ 200
export const runCreateCopyJob = (
  token: () => Promise<string>,
  input: CreateCopyJobInput,
  onStatus: (status: OperationStatus) => void,
  onCopyJobId: (id: string) => void,
  signal: AbortSignal,
) => Promise<{ copyJobId: string; runStarted: boolean }>; // stops and rethrows at the first failure
```

> **Done (2026-12-16), commit `bd4f3629`:** as specified, plus `CreateCopyJobInput.description` (the UI passes the
> text, pending D5) and `CopyJobNameInUseError`. Decision (advisor review, claude-opus-5.5, 85%): an existing job is
> adopted only when its destination connection is also the one this flow uses, so a same-named job writing to
> another account isn't adopted. The connection-name suffix stays parked on D4. Remaining risk noted by the
> advisor: right after Run, Fabric may not list the new run yet, so a very fast resume could start a second run.
> Tests: 10 in `createCopyJobFlow.test.ts`.

### WI-6 Management tab (astra)

Goal: the entry point and the list of copy jobs (section 3). Scope:

- Context menu entry "Copy data from Fabric OneLake", inside the existing `enableReverseEtl` block (D6); the API
  checks entry is renamed "Reverse ETL API checks" (D2).
- A per-container "OneLake copy jobs" tab (new `CollectionTabKind`), opened or re-activated from the menu.
- A table filled from the WI-2 scan as workspaces are checked: Name (link to Fabric), Workspace, Source, Connection,
  Last run; the per-row "Destination account can't be confirmed" error; the unreadable and failed-workspace notes with
  Retry.
- Toolbar: New copy job (wired in WI-7), Refresh, Set test tokens in dev builds (D1).
- Below the table: Manage connections in Fabric link (D8).
- Row actions: Run now and Cancel run (each re-reads only that row), Open in Fabric. Delete is WI-9.
- Strings (D7); E2E spec labels updated for the rename.

> **Done (2026-12-16), commit `984e33b3`:** container menu entry "Copy data from Fabric OneLake" (inside the
> existing `enableReverseEtl` block, D6) opens or re-activates a per-container "OneLake copy jobs" tab
> (`CollectionTabKind.ReverseEtlCopyJobs`, not restored after reload); progressive table, unconfirmed group, the two
> notes with Retry, Refresh, Run now / Cancel run re-reading one row, Open in Fabric, Manage connections, Set test
> tokens in dev builds (D1); `reverseEtl.title` renamed (D2); `getFabricEndpoints().portal` (D8). E2E spec labels
> updated to the approved text and the no-flag test also checks the new entry (not run). Also added
> "{{status}} · {{start}}" for a run without an end time, derived from the approved last-run string (leader, 90%).
> `ReverseEtlCopyJobsTab.tsx` isn't in `tsconfig.strict.json` (imports `TabsBase`). Advisor review
> (claude-opus-5.5): approved, 85%; noted risks: every row reads its full run history at once, Fabric may lag
> after Run now/Cancel, no tests for Run/Cancel errors. Tests: 5 in `CopyJobsTab.test.tsx`.

### WI-7 Create pane (astra)

Goal: the create flow's UI (section 4), on top of WI-3 to WI-6. Scope:

- A side pane opened by New copy job, one step at a time: Source, Job, Review, Create, with Previous and Cancel.
- Source: every workspace listed, ineligible ones disabled with the WI-3 reason; then item and table pickers; a
  duplicate (WI-2 rows) blocks Next.
- Job: name prefilled and checked against the workspace's items; Run after creation (on by default).
- Review: the changes that will be made (identity, container access, connection); the single confirmation (D9).
- Create: re-checks duplicates in the selected workspace (D10), runs the WI-5 flow with the D5 description, shows
  each operation's status, Retry on failure, View job on success. Drafts (WI-4) are saved at each step.

> **WI-7 done (2026-12-16), commit `1dd05999` (format: `e7212f9c`):** `CreateCopyJobPanel` with Source, Job,
> Review and Create steps as specified; New copy job enabled in the tab; View job highlights the row until
> Refresh; D5 description; D10 rescan of the selected workspace (`scanCopyJobs` optional `workspaceId`); shared
> `findReusableConnection` (behaviour unchanged). Decisions (leader, 90%): `loadEligibility` gained an optional
> `onWorkspaces` callback so pending workspaces are listed with a spinner, as the design shows; `CopyJobsTab.tsx`
> and `CreateCopyJobPanel.tsx` are not in `tsconfig.strict.json`, because the draft store imports
> `AppStatePersistenceUtility` (not strict-clean), and changing that would reopen D3. "Done" from the proposal uses
> the existing "Close", and "Back" the existing "Previous". Advisor review (claude-opus-5.5): approved, 85%; noted
> risks: the name check is case-sensitive (a case-only clash surfaces at Create as the name-conflict error), Retry
> skips the D10 rescan, Review's identity lines come from the eligibility loaded when the pane opened. Tests: 6 in
> `CreateCopyJobPanel.test.tsx`, 1 each in `copyJobScan.test.ts` and `workspaceEligibility.test.ts`.

### WI-8 Resume (terra)

Goal: recover an interrupted setup (section 5.5). Scope:

- Tab: a banner for this container's unfinished draft, with Resume and Discard.
- New copy job while a draft exists asks "Resume the unfinished setup, or start over?".
- When the tab's first scan finds no copy jobs, the pane opens by itself, on the draft if there is one.
- Resuming re-checks the draft: the workspace is still listed and usable, the item and table still exist, no
  duplicate. It goes back to Source with a message for the first check that fails; otherwise it opens on Review, or
  re-runs the create flow when the copy job was already created (leader, 85%: the user already confirmed on
  Review).
- Strings (D9).

> **WI-8 done (2026-12-16), commit `57ed2b66` (format: `a99f0e51`):** banner, resume-or-start-over prompt,
> one-time auto-open when the first scan finds nothing, and resume checks as specified. Decisions: duplicate checks
> ignore the draft's own copy job (leader, 95%); resuming a draft that has a copy job ID re-runs the create flow
> without asking again (leader, 85%). Advisor review (claude-opus-5.5, 80%, then 85% after rework): the draft's copy
> job ID is kept only while the selection still matches the draft's source; the tab re-reads the draft and
> rescans when the side panel closes (its X doesn't call `onFinished`); auto-open is skipped when a panel or the
> prompt is open. Tests were fixed to pass in one combined run (mock isolation, awaited scripts, longer timeouts
> for the slow UI walkthroughs; no assertion removed). Lint: three `react-hooks/exhaustive-deps` warnings in
> `CopyJobsTab.tsx` and `CreateCopyJobPanel.tsx` (intentional run-once effects), no errors. Tests: 13 added across
> `CopyJobsTab.test.tsx` and `CreateCopyJobPanel.test.tsx`, plus 1 for the self-duplicate case and 3 for the review
> fixes.

### WI-9 Delete (astra)

Goal: the row's Delete action (section 3.4). Scope:

- A confirmation dialog that always deletes the Fabric copy job.
- Unchecked options, each shown only when no other copy job needs it and the user has the permission: delete the
  connection (connection Owner), and remove the workspace identity's container-level role assignment (can delete
  role assignments on the account; WI-1 `removeContainerAccess`).
- A warning that only copy jobs are checked; the workspace identity itself is never deleted.
- Strings (D9).

> **WI-9 done (2026-12-16), commit `ec75d7ee` (format: `5a530355`):** Delete row action and
> `DeleteCopyJobDialog` as specified; `readWorkspaceCopyJobs` in `copyJobScan.ts` (scan unchanged). Decisions: the
> cleanup checks read every copy job in the deleted job's workspace, and offer no option if any definition can't be
> read (leader, 90%); focus returns to Refresh after a delete (agent, accepted by the leader: the trigger row is
> gone). Advisor review (claude-opus-5.5, 75%, then 85% after rework): "another job writes to this container" is
> decided from destinations only, via the new `CopyJobContentSummary.destinationContainers`, so file or query
> sources are counted. Remaining risks: connections are tenant-wide but only this workspace's jobs are checked
> (accepted in section 3.4); activities are read only from the top-level `activities`. Tests: 7 dialog, 2 scan,
> 1 tab, 1 parser.
> Follow-up commit `76e2326a`: one slow tab test given the shared 30 s walkthrough timeout after it timed out under full-suite load (no assertion changed).

## 11. Run report and next steps (2026-12-16)

All nine work items are committed on `users/languy/reverse-etl` (not pushed). The whole feature is behind
`enableReverseEtl` (D6); the API checks pane is unchanged except for its label.

### Not yet verified in a running Explorer

Every Fabric and ARM call is mocked in the unit tests. Try with the `/dev-server` skill and
`?feature.enableReverseEtl=true`; first open **Reverse ETL API checks** and set the Fabric and Storage test tokens
(production tokens fail with AADSTS65002 until preauthorization lands). Then, from a container's menu:

1. **Copy data from Fabric OneLake:** the tab opens, rows appear, Run now, Cancel run and Open in Fabric work;
   opening it again for the same container switches to the existing tab.
2. **New copy job:** ineligible workspaces are disabled with their reason, the dropdowns work inside the side panel,
   then Review, Create and the progress list.
3. **Resume:** close the pane mid-flow (including with its X), check the banner, then Resume and Start over.
4. **Delete:** both cleanup options appear only when allowed.

The E2E spec `test/sql/reverseEtl.spec.ts` was updated for the new labels but not run.

### Checks run

- `npm run build:ci`: passed (0 errors, 84 warnings; 3 are `react-hooks/exhaustive-deps` in `CopyJobsTab.tsx` and
  `CreateCopyJobPanel.tsx`, intentional run-once effects).
- `npm test`: 2450 passed, 3 failed, 4 skipped (207 suites). `node --test utils/*.test.js`: 26 passed.
  - `CopyJobsTab.test.tsx`: one timeout under full-suite load, fixed in `76e2326a`.
  - `ReverseEtlApiChecks.test.tsx` (prototype pane): two failures under load only; both passed on rerun. Not changed.
  - `ShellTypeFactory.test.tsx`: fails consistently, already before this run, since `7511cba7` (2026-11-27) moved
    `getMsalInstance` to `MsalUtils.ts`, which breaks that test's `AuthorizationUtils` mock. Not changed.
- Jest takes several minutes to start on the dev machine; the full suite took about 11 minutes.

### Remaining risks (from the reviews)

- Fabric may not list the new run or status straight away after Cancel run.
- Each tab row reads its copy job's full run history, all rows at once.
- The job-name check is case-sensitive; a case-only clash surfaces at Create as the name-conflict error.
- Retry skips the D10 duplicate rescan; Review's identity lines come from the eligibility loaded when the pane
  opened.
- Right after Run, Fabric may not list the new run yet, so a very fast resume could start a second run.
- Delete checks connection use only in the job's workspace, though connections are tenant-wide; copy job activities
  are read only from the top-level `activities`.
- `coversContainer` (used by `listContainerWriters`) compares database and container names case-insensitively, so
  eligibility can over-report a writer for a container whose name differs only by case (read-only effect).

### Next steps

1. Try the four flows above in the running Explorer, then run the E2E spec.
2. Push the branch and open a PR.
3. Optionally, in a separate change: fix `ShellTypeFactory.test.tsx`; make `coversContainer` case-sensitive on the
   database and container; read only the latest run per row.
4. Open questions in section 9, notably confirmation from the Data Factory team that copy jobs are supported with
   workspace identity connections, and FPA preauthorization (see `reverse-etl-fabric-fpa-plan.md`).

### Usage (12:40 to about 16:50 UTC)

| Role            | Model           |    AIU | Share |
| --------------- | --------------- | -----: | ----: |
| Leader          | claude-opus-5.5 | 3654.5 |   63% |
| Coding          | gpt-6.2-astra   | 1403.1 |   24% |
| Coding          | gpt-6.1-terra   |  126.4 |    2% |
| Advisor reviews | claude-opus-5.5 |  559.5 |   10% |
| Checks          | claude-opus-5.5 |   31.7 |    1% |
| Total           |                 | 5775.2 |       |

The leader's share is mostly context re-sent on every turn; WI-8 took three rework rounds, one only for test
isolation. For the next run: start a fresh session after each round, and require isolated mocks in test prompts.
