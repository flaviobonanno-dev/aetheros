// Smoke end-to-end: gateway su porta libera -> install sample -> tool agent
// con idempotenza -> workflow con approval -> audit. Uscita != 0 se fallisce.
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { createGateway } from "../apps/gateway/src/server.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aether-smoke-"));
const { server } = createGateway({ dataDir: dir });
await new Promise(r => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;
const call = async (method, p, body, key = "aether-admin-dev") => {
  const res = await fetch(base + p, { method, headers: { "Content-Type": "application/json", "x-api-key": key },
                                       body: body ? JSON.stringify(body) : undefined });
  const data = await res.json();
  if (!res.ok) throw new Error(`${method} ${p} -> ${res.status} ${JSON.stringify(data)}`);
  return data;
};
const check = (label, cond) => { console.log(`${cond ? "✓" : "✗"} ${label}`); if (!cond) process.exitCode = 1; };

try {
  const gui = await fetch(base + "/");
  check("GUI servita", gui.status === 200 && (await gui.text()).includes("AetherOS"));
  const installed = await call("POST", "/api/store/install-sample");
  check("sample app installata+abilitata", installed.app.status === "enabled");
  const chat = await call("POST", "/api/agent/chat",
    { message: 'tool invoice.create {"customer":"Smoke Srl","amount":42,"idempotency_key":"smoke-1"}' }, "aether-agent-dev");
  check("agente (demo) invoca invoice.create", chat.tool_events[0].result.status === "ok");
  const again = await call("POST", "/api/tools/invoke",
    { tool: "invoice.create", input: { customer: "Smoke Srl", amount: 42 }, idempotency_key: "smoke-1", actor_type: "agent" },
    "aether-agent-dev");
  check("idempotenza: stesso risultato, nessuna doppia fattura",
        again.data.id === chat.tool_events[0].result.data.id);
  const started = await call("POST", "/api/workflows/start",
    { workflow_id: "invoice-approval", input: { customer: "Workflow Srl", amount: 777 } });
  check("workflow in attesa di approvazione", started.run.status === "waiting_approval");
  const state = await call("GET", "/api/state");
  const approval = state.approvals.find(a => a.status === "pending" && a.kind === "workflow");
  const resolved = await call("POST", `/api/approvals/${approval.approval_id}/resolve`, { approved: true });
  check("workflow completato dopo approvazione", resolved.result.status === "completed");
  const list = await call("POST", "/api/tools/invoke", { tool: "invoice.list", input: {} });
  check("2 fatture, seconda approvata", list.data.invoices.length === 2 && list.data.invoices[1].status === "approved");
  const audit = await call("GET", "/api/audit");
  check(`audit trail presente (${audit.audit.length} record)`, audit.audit.length >= 5);
  console.log(process.exitCode ? "SMOKE FALLITO" : "SMOKE OK");
} finally {
  server.close(); fs.rmSync(dir, { recursive: true, force: true });
}
