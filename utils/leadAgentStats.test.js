const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const script = path.resolve(__dirname, "../.github/skills/lead/scripts/agent-stats.mjs");
const timestamp = "2026-11-10T12:00:00.000Z";

function event(type, data, agentId, at = timestamp) {
  return { type, data, agentId, timestamp: at };
}

function usage(model, values = {}, agentId, at) {
  return event("session.usage_record", { usage: { model, ...values } }, agentId, at);
}

function toolRun(agentId, id, toolName, command, success, end) {
  return [
    event("tool.execution_start", { toolCallId: id, toolName, arguments: { command } }, agentId),
    event("tool.execution_complete", { toolCallId: id, success }, agentId, end),
  ];
}

function run(events, args = []) {
  const session = fs.mkdtempSync(path.join(os.tmpdir(), "lead-agent-stats-"));
  try {
    fs.writeFileSync(path.join(session, "events.jsonl"), events.map((e) => JSON.stringify(e)).join("\n"));
    return spawnSync(process.execPath, [script, "--session", session, ...args], { encoding: "utf8" });
  } finally {
    fs.rmSync(session, { recursive: true, force: true });
  }
}

test("summary separates the same model into leading and coding, and totals by role", () => {
  const result = run(
    [
      usage("astra", { duration: 1000, inputTokens: 100, outputTokens: 20, copilotUsage: { totalNanoAiu: 2e9 } }),
      event("subagent.started", { agentName: "general-purpose", agentDisplayName: "implementation" }, "coder"),
      usage(
        "astra",
        { duration: 2000, inputTokens: 200, outputTokens: 30, copilotUsage: { totalNanoAiu: 3e9 } },
        "coder",
      ),
      event("subagent.started", { agentName: "code-review", agentDisplayName: "advisor" }, "reviewer"),
      usage(
        "opus",
        { duration: 3000, inputTokens: 300, outputTokens: 40, copilotUsage: { totalNanoAiu: 5e9 } },
        "reviewer",
      ),
    ],
    ["--summary", "--role", "reviewer=advisor"],
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\| astra \| coding \| 1 \| 2s \| 3\.0 \| 30\.0% \|/);
  assert.match(result.stdout, /\| astra \| leader \| 1 \| 1s \| 2\.0 \| 20\.0% \|/);
  assert.match(result.stdout, /\| opus \| advisor \| 1 \| 3s \| 5\.0 \| 50\.0% \|/);
  assert.match(result.stdout, /\| leader \| 1 \| 1s \| 2\.0 \| 20\.0% \|/);
  assert.match(result.stdout, /\| coding \| 1 \| 2s \| 3\.0 \| 30\.0% \|/);
  assert.match(result.stdout, /leader 2\.0 AIU, subagents 8\.0 AIU, run 10\.0 AIU/);
});

test("summary includes host token categories without adding cache or reasoning to other tokens", () => {
  const result = run(
    [
      usage("astra", {
        inputTokens: 1000,
        outputTokens: 100,
        cacheReadTokens: 800,
        cacheWriteTokens: 150,
        reasoningTokens: 25,
      }),
    ],
    ["--summary"],
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\| astra \| leader \| 1,000 \| 100 \| 800 \| 150 \| 25 \|/);
  assert.match(result.stdout, /Cache and reasoning fields may overlap input\/output/);
});

test("missing metrics remain unavailable while explicitly reported zeros remain zero", () => {
  const result = run([usage("astra", { inputTokens: 0, cacheReadTokens: 0 })], ["--summary"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\| astra \| leader \| 1 \| not reported by host \| not reported by host \| - \|/);
  assert.match(
    result.stdout,
    /\| astra \| leader \| 0 \| not reported by host \| 0 \| not reported by host \| not reported by host \|/,
  );
});

test("partially reported metrics are labelled instead of presented as complete totals", () => {
  const result = run(
    [usage("astra", { duration: 1000, inputTokens: 25, copilotUsage: { totalNanoAiu: 2e9 } }), usage("astra")],
    ["--summary"],
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /1s \(partial\)/);
  assert.match(result.stdout, /2\.0 \(partial\)/);
  assert.match(result.stdout, /25 \(partial\)/);
  assert.match(result.stdout, /Shares use reported AIU only/);
});

test("run totals do not substitute zero for an unreported leader cost or duration", () => {
  const result = run([usage("astra"), usage("luna", { copilotUsage: { totalNanoAiu: 1e9 } }, "runner")], ["--summary"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /leader AIU not reported by host, subagents 1\.0 AIU, run 1\.0 \(partial\) AIU/);
  assert.match(result.stdout, /leader model requests 1, not reported by host summed/);
});

test("role metadata survives a since cutoff while earlier usage is excluded", () => {
  const result = run(
    [
      event("subagent.started", { agentName: "task", agentDisplayName: "checks" }, "runner", "2026-11-10T11:00:00Z"),
      usage("old-model", { copilotUsage: { totalNanoAiu: 99e9 } }, "runner", "2026-11-10T11:00:01Z"),
      usage("new-model", { copilotUsage: { totalNanoAiu: 1e9 } }, "runner"),
    ],
    ["--summary", "--since", timestamp],
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\| new-model \| checks \| 1 \|/);
  assert.doesNotMatch(result.stdout, /old-model|99\.0/);
});

test("explicit roles override agent types and all attempts contribute to usage", () => {
  const result = run(
    [
      event("subagent.started", { agentName: "general-purpose" }, "advisor"),
      usage("astra", { copilotUsage: { totalNanoAiu: 1e9 } }, "advisor"),
      event("subagent.failed", { error: "cancelled" }, "advisor"),
      event("subagent.started", { agentName: "explore" }, "reader"),
      usage("luna", { copilotUsage: { totalNanoAiu: 2e9 } }, "reader"),
      usage("other", { copilotUsage: { totalNanoAiu: 3e9 } }, "unknown"),
    ],
    ["--summary", "--role", "advisor=advisor"],
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\| astra \| advisor \|/);
  assert.match(result.stdout, /\| luna \| exploration \|/);
  assert.match(result.stdout, /\| other \| unclassified \|/);
  assert.match(result.stdout, /run 6\.0 AIU/);
});

test("model switches and missing model identifiers are kept in separate rows", () => {
  const result = run([usage("astra"), usage("luna"), usage(undefined)], ["--summary"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\| astra \| leader \| 1 \|/);
  assert.match(result.stdout, /\| luna \| leader \| 1 \|/);
  assert.match(result.stdout, /\| not reported by host \| leader \| 1 \|/);
});

test("agent detail selection does not narrow whole-run summary totals", () => {
  const result = run(
    [
      usage("astra", { copilotUsage: { totalNanoAiu: 1e9 } }),
      usage("luna", { copilotUsage: { totalNanoAiu: 2e9 } }, "coder"),
    ],
    ["--summary", "--agent", "coder", "--role", "coder=coding"],
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\| astra \| leader \|/);
  assert.match(result.stdout, /\| luna \| coding \|/);
  assert.match(result.stdout, /run 3\.0 AIU/);
});

test("checkpoint details retain elapsed, tool, check and usage reporting", () => {
  const result = run(
    [
      event("subagent.started", { agentName: "task", agentDisplayName: "runner" }, "runner"),
      usage("luna", { duration: 1000, inputTokens: 25, copilotUsage: { totalNanoAiu: 1e9 } }, "runner"),
      ...toolRun("runner", "build", "bash", "npm run build", false, "2026-11-10T12:00:02Z"),
      event("subagent.completed", {}, "runner", "2026-11-10T12:00:03Z"),
    ],
    ["--agent", "runner"],
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /runner \[task; luna\] idle, turns 1/);
  assert.match(result.stdout, /elapsed 3s/);
  assert.match(result.stdout, /tests\/builds: 1 run\(s\), 2s, 1 failed/);
  assert.match(result.stdout, /tokens in 25/);
  assert.match(result.stdout, /out not reported by host/);
  assert.doesNotMatch(result.stdout, /Usage by model and role/);
});

test("check runs are counted from the Windows powershell tool, not only bash", () => {
  const result = run(
    [
      event("subagent.started", { agentName: "task", agentDisplayName: "runner" }, "runner"),
      ...toolRun(
        "runner",
        "tests",
        "powershell",
        "npm run test:file -- src/Foo.test.tsx",
        true,
        "2026-11-10T12:00:02Z",
      ),
      ...toolRun("runner", "listing", "powershell", "Get-ChildItem src", true, "2026-11-10T12:00:03Z"),
    ],
    ["--agent", "runner"],
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /tests\/builds: 1 run\(s\), 2s, 0 failed/);
});

test("this repository's check commands are recognised", () => {
  const commands = [
    "npm run compile",
    "npm run compile:strict",
    "npm run build:ci",
    "npm run format:check",
    "npx eslint src/Foo.tsx",
    "npx playwright test test/sql/reverseEtl.spec.ts",
    "node --test utils/leadAgentStats.test.js",
  ];
  const events = [event("subagent.started", { agentName: "task", agentDisplayName: "runner" }, "runner")];
  commands.forEach((command, i) => events.push(...toolRun("runner", `c${i}`, "powershell", command, true)));
  const result = run(events, ["--agent", "runner"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`tests/builds: ${commands.length} run\\(s\\)`));
});

test("summary handles an empty usage window", () => {
  const result = run([], ["--summary"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /No model usage reported in this window/);
  assert.match(result.stdout, /AIU not reported by host/);
});

test("invalid role assignments fail with actionable CLI errors", () => {
  for (const role of ["coder", "coder=made-up", "=advisor"]) {
    const result = run([], ["--role", role]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /--role must be <agent_id>=/);
  }
});
