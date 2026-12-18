import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { validateManifest, validateWorkflow, validateAgainstSchema } from "../packages/schemas/src/index.js";
import { createGateway } from "../apps/gateway/src/server.js";

const sampleManifest = JSON.parse(fs.readFileSync("examples/sample-app-invoice-flow/app.manifest.json", "utf8"));

async function withGateway(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aether-test-"));
  const { server } = createGateway({ dataDir: dir });
  await new Promise(r => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, body, key = "aether-admin-dev") => {
    const res = await fetch(base + p, { method, headers: { "Content-Type": "application/json", "x-api-key": key },
                                         body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: await res.json() };
  };
  try { await fn(call); } finally { server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
}

test("schema validation: manifest e workflow", () => {
  assert.deepEqual(validateManifest(sampleManifest), []);
  assert.ok(validateManifest({ id: "BAD ID" }).length > 3);
  assert.ok(validateManifest({ ...sampleManifest, tools: [{ name: "x", description: "y", side_effects: "boom", input_schema: {} }] }).length >= 2);
  assert.deepEqual(validateWorkflow({ id: "w", name: "W", steps: [{ id: "a", type: "approval" }] }), []);
  assert.ok(validateWorkflow({ id: "w", name: "W", steps: [{ id: "a", type: "tool" }] }).length >= 1);
  assert.ok(validateAgainstSchema({ type: "object", required: ["a"] }, {}).length === 1);
});

test("auth e RBAC: viewer non invoca write, senza key 401", async () => {
  await withGateway(async call => {
    assert.equal((await call("GET", "/api/state", null, "chiave-sbagliata")).status, 401);
    await call("POST", "/api/store/install-sample");
    const denied = await call("POST", "/api/tools/invoke",
      { tool: "invoice.create", input: { customer: "A", amount: 10 }, idempotency_key: "k1" }, "aether-viewer-dev");
    assert.equal(denied.status, 403);
    const read = await call("POST", "/api/tools/invoke", { tool: "invoice.list", input: {} }, "aether-viewer-dev");
    assert.equal(read.data.status, "ok");
  });
});

test("install lifecycle + idempotenza + dry-run", async () => {
  await withGateway(async call => {
    const installed = await call("POST", "/api/store/install-sample");
    assert.equal(installed.status, 201);
    assert.equal(installed.data.app.status, "enabled");

    const first = await call("POST", "/api/tools/invoke",
      { tool: "invoice.create", input: { customer: "Acme", amount: 100 }, idempotency_key: "abc", actor_type: "agent" },
      "aether-agent-dev");
    assert.equal(first.data.status, "ok");
    const replay = await call("POST", "/api/tools/invoke",
      { tool: "invoice.create", input: { customer: "Acme", amount: 100 }, idempotency_key: "abc", actor_type: "agent" },
      "aether-agent-dev");
    assert.equal(replay.data.data.id, first.data.data.id);
    assert.match(replay.data.warnings.join(" "), /idempotent replay/);
    const conflict = await call("POST", "/api/tools/invoke",
      { tool: "invoice.create", input: { customer: "Altra", amount: 5 }, idempotency_key: "abc" }, "aether-agent-dev");
    assert.equal(conflict.status, 409);

    const dry = await call("POST", "/api/tools/invoke",
      { tool: "invoice.create", input: { customer: "Dry", amount: 1 }, idempotency_key: "dry", dry_run: true });
    assert.equal(dry.data.status, "dry_run");
    const list = await call("POST", "/api/tools/invoke", { tool: "invoice.list", input: {} });
    assert.equal(list.data.data.invoices.length, 1); // dry-run e replay non hanno creato nulla

    const disabled = await call("POST", "/api/store/apps/invoice-flow/disable");
    assert.equal(disabled.data.app.status, "disabled");
    const gone = await call("POST", "/api/tools/invoke", { tool: "invoice.list", input: {} });
    assert.equal(gone.status, 404);
    await call("POST", "/api/store/apps/invoice-flow/enable");
    const back = await call("POST", "/api/tools/invoke", { tool: "invoice.list", input: {} });
    assert.equal(back.data.status, "ok");
  });
});

test("approval: tool destructive non esegue finché non approvato", async () => {
  await withGateway(async call => {
    await call("POST", "/api/store/install-sample");
    const created = await call("POST", "/api/tools/invoke",
      { tool: "invoice.create", input: { customer: "Beta", amount: 50 }, idempotency_key: "b1" });
    const pending = await call("POST", "/api/tools/invoke",
      { tool: "invoice.approve", input: { id: created.data.data.id } }, "aether-operator-dev");
    assert.equal(pending.data.status, "approval_required");
    let list = await call("POST", "/api/tools/invoke", { tool: "invoice.list", input: {} });
    assert.equal(list.data.data.invoices[0].status, "draft");
    const resolved = await call("POST", `/api/approvals/${pending.data.data.approval_id}/resolve`, { approved: true });
    assert.equal(resolved.data.result.data.status, "approved");
    list = await call("POST", "/api/tools/invoke", { tool: "invoice.list", input: {} });
    assert.equal(list.data.data.invoices[0].status, "approved");
  });
});

test("workflow: approval gate, transizioni, replay, audit", async () => {
  await withGateway(async call => {
    await call("POST", "/api/store/install-sample");
    const started = await call("POST", "/api/workflows/start",
      { workflow_id: "invoice-approval", input: { customer: "Gamma", amount: 900 } });
    assert.equal(started.data.run.status, "waiting_approval");
    const state = await call("GET", "/api/state");
    const approval = state.data.approvals.find(a => a.status === "pending" && a.kind === "workflow");
    assert.ok(approval);
    const resolved = await call("POST", `/api/approvals/${approval.approval_id}/resolve`, { approved: true });
    assert.equal(resolved.data.result.status, "completed");
    const list = await call("POST", "/api/tools/invoke", { tool: "invoice.list", input: {} });
    assert.equal(list.data.data.invoices[0].status, "approved");

    const replay = await call("POST", `/api/workflows/runs/${started.data.run.run_id}/replay`);
    assert.equal(replay.data.run.replay_of, started.data.run.run_id);
    assert.equal(replay.data.run.status, "waiting_approval");

    const audit = await call("GET", "/api/audit");
    assert.ok(audit.data.audit.some(a => a.type === "tool.invoke" && a.tool === "invoice.create"));
    assert.ok(audit.data.audit.every((a, i) => a.seq === i + 1));
  });
});

test("workflow: compensazione su rifiuto approvazione", async () => {
  await withGateway(async call => {
    await call("POST", "/api/store/install-sample");
    const started = await call("POST", "/api/workflows/start",
      { workflow_id: "invoice-approval", input: { customer: "Delta", amount: 10 } });
    const state = await call("GET", "/api/state");
    const approval = state.data.approvals.find(a => a.status === "pending");
    const resolved = await call("POST", `/api/approvals/${approval.approval_id}/resolve`, { approved: false });
    assert.equal(resolved.data.result.status, "failed");
    const list = await call("POST", "/api/tools/invoke", { tool: "invoice.list", input: {} });
    assert.equal(list.data.data.invoices[0].status, "cancelled"); // compensazione eseguita
  });
});

test("agent demo offline invoca tool", async () => {
  await withGateway(async call => {
    await call("POST", "/api/store/install-sample");
    const chat = await call("POST", "/api/agent/chat", { message: "tool invoice.list {}" }, "aether-agent-dev");
    assert.equal(chat.data.mode, "demo");
    assert.equal(chat.data.tool_events[0].tool, "invoice.list");
  });
});
