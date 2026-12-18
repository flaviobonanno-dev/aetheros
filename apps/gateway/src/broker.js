// Tool Registry & MCP/Function-Calling Broker: discovery, execution con
// idempotenza/dry-run/approval, policy RBAC, audit di ogni invocazione.
import { createHash, randomUUID } from "node:crypto";
import { validateAgainstSchema } from "../../../packages/schemas/src/index.js";
import { canInvoke, canApprove } from "./auth.js";

export class BrokerError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export class ToolBroker {
  constructor(store, bus, registry) {
    this.store = store; this.bus = bus; this.registry = registry;
    this.onApprovalResolved = null; // collegato dal workflow engine
  }

  envelope(status, data, traceId, extra = {}) {
    return { status, data, artifacts: extra.artifacts || [], warnings: extra.warnings || [],
             next_suggested_tools: extra.next || [], trace_id: traceId };
  }

  coreTools() {
    return [
      { name: "registry.list_apps", description: "Elenca app installate e stato lifecycle", side_effects: "read",
        input_schema: { type: "object", properties: {} }, app_id: "core" },
      { name: "tools.search", description: "Cerca tool attivi per parola chiave", side_effects: "read",
        input_schema: { type: "object", properties: { query: { type: "string" } } }, app_id: "core" },
      { name: "tools.describe", description: "Schema completo di un tool", side_effects: "read",
        input_schema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] }, app_id: "core" },
      { name: "approvals.request", description: "Richiedi approvazione umana", side_effects: "write",
        input_schema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] }, app_id: "core" },
      { name: "workflows.start", description: "Avvia un workflow definito", side_effects: "write",
        input_schema: { type: "object", properties: { workflow_id: { type: "string" }, input: { type: "object" } },
                        required: ["workflow_id"] }, app_id: "core" },
    ];
  }

  searchTools(query = "") {
    const q = query.toLowerCase();
    return [...this.coreTools(), ...this.registry.allTools()]
      .filter(t => !q || t.name.toLowerCase().includes(q) || t.description.toLowerCase().includes(q));
  }

  describeTool(name) {
    return this.searchTools().find(t => t.name === name) || null;
  }

  requestApproval({ kind, title, actor, run_id = null, step_id = null, invocation = null }) {
    const approval = { approval_id: randomUUID(), kind, title, actor, run_id, step_id,
                       invocation, status: "pending", created_at: new Date().toISOString(),
                       resolved_by: null, resolved_at: null };
    this.store.data.approvals[approval.approval_id] = approval;
    this.store.save();
    this.store.audit({ type: "approval.requested", approval_id: approval.approval_id, title, actor });
    this.bus.emit("approval.requested", { approval_id: approval.approval_id, title });
    return approval;
  }

  async resolveApproval(approvalId, approved, actor, role) {
    if (!canApprove(role)) throw new BrokerError("Ruolo non autorizzato ad approvare", 403);
    const approval = this.store.data.approvals[approvalId];
    if (!approval) throw new BrokerError("Approval sconosciuta", 404);
    if (approval.status !== "pending") throw new BrokerError(`Approval già ${approval.status}`, 409);
    approval.status = approved ? "approved" : "rejected";
    approval.resolved_by = actor; approval.resolved_at = new Date().toISOString();
    this.store.save();
    this.store.audit({ type: "approval.resolved", approval_id: approvalId, approved, actor });
    let result = null;
    if (approval.kind === "tool" && approved && approval.invocation) {
      result = await this.invoke(approval.invocation.tool, approval.invocation.input,
        { ...approval.invocation.options, approved: true });
    }
    if (approval.kind === "workflow" && this.onApprovalResolved)
      result = await this.onApprovalResolved(approval.run_id, approved);
    return { approval, result };
  }

  async invoke(toolName, input = {}, options = {}) {
    const traceId = randomUUID();
    const actor = options.actor || "unknown";
    const actorType = options.actor_type || "human";
    const role = options.role || (actorType === "workflow" ? "operator" : "viewer");

    // Tool core di discovery/governance
    if (toolName === "registry.list_apps")
      return this.envelope("ok", { apps: this.registry.list() }, traceId, { next: ["tools.search"] });
    if (toolName === "tools.search")
      return this.envelope("ok", { tools: this.searchTools(input.query || "") }, traceId, { next: ["tools.describe"] });
    if (toolName === "tools.describe") {
      const tool = this.describeTool(input.name);
      if (!tool) throw new BrokerError(`Tool sconosciuto: ${input.name}`, 404);
      return this.envelope("ok", { tool }, traceId);
    }
    if (toolName === "approvals.request") {
      const approval = this.requestApproval({ kind: "manual", title: input.title, actor });
      return this.envelope("ok", { approval }, traceId);
    }

    const found = this.registry.findTool(toolName);
    if (!found) throw new BrokerError(`Tool sconosciuto o app non abilitata: ${toolName}`, 404);
    const { app, tool, handler } = found;

    const inputErrors = validateAgainstSchema(tool.input_schema, input);
    if (inputErrors.length) throw new BrokerError(`Input non valido: ${inputErrors.join("; ")}`);
    const gated = tool.requires_approval || tool.side_effects === "destructive";
    if (!options.compensation && !options.approved && !canInvoke(role, tool.side_effects)
        && !(gated && ["agent", "operator", "admin"].includes(role)))
      throw new BrokerError(`Ruolo ${role} non può invocare tool ${tool.side_effects}`, 403);
    if (tool.idempotency_key_required && !options.idempotency_key)
      throw new BrokerError(`Tool ${toolName}: idempotency_key obbligatoria`);

    // Idempotenza: stessa chiave+payload = stesso risultato; payload diverso = errore
    const idemKey = options.idempotency_key ? `${toolName}:${options.idempotency_key}` : null;
    const payloadHash = hash(input);
    if (idemKey && this.store.data.idempotency[idemKey]) {
      const record = this.store.data.idempotency[idemKey];
      if (record.payload_hash !== payloadHash)
        throw new BrokerError("Idempotency key riusata con payload diverso", 409);
      this.store.audit({ type: "tool.invoke.idempotent_replay", tool: toolName, actor, actor_type: actorType, trace_id: traceId });
      return { ...record.result, warnings: [...(record.result.warnings || []), "idempotent replay: non rieseguito"] };
    }

    if (options.dry_run) {
      this.store.audit({ type: "tool.invoke.dry_run", tool: toolName, actor, actor_type: actorType, trace_id: traceId });
      return this.envelope("dry_run", { would_execute: toolName, input, side_effects: tool.side_effects }, traceId);
    }

    const needsApproval = (tool.requires_approval || tool.side_effects === "destructive") && !options.approved;
    if (needsApproval) {
      const approval = this.requestApproval({ kind: "tool", actor,
        title: `Eseguire ${toolName} (${tool.side_effects})`,
        invocation: { tool: toolName, input, options: { actor, actor_type: actorType, role,
                      idempotency_key: options.idempotency_key, run_id: options.run_id } } });
      return this.envelope("approval_required", { approval_id: approval.approval_id, tool: toolName }, traceId,
        { next: ["approvals.resolve"] });
    }

    const ctx = { app_id: app.manifest.id, actor, actor_type: actorType, run_id: options.run_id || null,
                  trace_id: traceId, state: this.store.data.app_state[app.manifest.id] ??= {},
                  log: (...a) => console.log(`[tool:${toolName}]`, ...a) };
    let output;
    try {
      output = await handler(input, ctx);
    } catch (e) {
      this.store.audit({ type: "tool.invoke.failed", tool: toolName, actor, actor_type: actorType, error: e.message, trace_id: traceId });
      throw new BrokerError(`Tool ${toolName} fallito: ${e.message}`, 500);
    }
    if (output === null || typeof output !== "object") output = { value: output };
    const outputErrors = tool.output_schema ? validateAgainstSchema(tool.output_schema, output) : [];
    const result = this.envelope("ok", output, traceId,
      { warnings: outputErrors.map(e => `output schema: ${e}`) });
    if (idemKey) this.store.data.idempotency[idemKey] = { payload_hash: payloadHash, result, at: new Date().toISOString() };
    this.store.save();
    this.store.audit({ type: "tool.invoke", tool: toolName, app_id: app.manifest.id, actor,
                       actor_type: actorType, run_id: options.run_id || null, trace_id: traceId });
    this.bus.emit("tool.invoked", { tool: toolName, app_id: app.manifest.id, actor, trace_id: traceId });
    return result;
  }
}
