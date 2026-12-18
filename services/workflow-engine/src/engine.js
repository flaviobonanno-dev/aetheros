// Workflow & Procedural Engine: state machine con step tool/approval/condition,
// retry, compensazione (Saga), pause/resume, replay da audit.
// TODO(production): esecuzione distribuita Temporal/BullMQ + timer SLA reali;
// contratto define/start/step/pause/resume/replay invariato.
import { randomUUID } from "node:crypto";
import { validateWorkflow } from "../../../packages/schemas/src/index.js";

export class WorkflowError extends Error {}

function resolveTemplates(value, context) {
  if (typeof value === "string") {
    const exact = value.match(/^\{\{(.+)\}\}$/);
    const lookup = path => path.trim().split(".").reduce((acc, k) => acc?.[k], context);
    if (exact) return lookup(exact[1]);
    return value.replace(/\{\{(.+?)\}\}/g, (_, p) => String(lookup(p) ?? ""));
  }
  if (Array.isArray(value)) return value.map(v => resolveTemplates(v, context));
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveTemplates(v, context)]));
  return value;
}

export class WorkflowEngine {
  constructor(store, bus, invokeTool, requestApproval) {
    this.store = store; this.bus = bus;
    this.invokeTool = invokeTool; this.requestApproval = requestApproval;
  }

  define(def, actor) {
    const errors = validateWorkflow(def);
    if (errors.length) throw new WorkflowError(`Workflow non valido: ${errors.join("; ")}`);
    this.store.data.workflows[def.id] = { ...def, defined_by: actor, defined_at: new Date().toISOString() };
    this.store.save();
    this.bus.emit("workflow.defined", { workflow_id: def.id, actor });
    return this.store.data.workflows[def.id];
  }

  listDefinitions() { return Object.values(this.store.data.workflows); }
  listRuns() { return Object.values(this.store.data.runs); }
  getRun(runId) { return this.store.data.runs[runId] || null; }

  async start(workflowId, input, actor, replayOf = null) {
    const def = this.store.data.workflows[workflowId];
    if (!def) throw new WorkflowError(`Workflow sconosciuto: ${workflowId}`);
    const run = { run_id: randomUUID(), workflow_id: workflowId, status: "running",
                  input: input || {}, context: { input: input || {}, steps: {} },
                  current_step: def.steps[0].id, history: [], actor, replay_of: replayOf,
                  started_at: new Date().toISOString(), finished_at: null };
    this.store.data.runs[run.run_id] = run;
    this.store.save();
    this.bus.emit("workflow.started", { run_id: run.run_id, workflow_id: workflowId, actor });
    return this.advance(run);
  }

  async advance(run) {
    const def = this.store.data.workflows[run.workflow_id];
    while (run.status === "running") {
      const step = def.steps.find(s => s.id === run.current_step);
      if (!step) { run.status = "completed"; break; }
      try {
        if (step.type === "approval") {
          const approval = this.requestApproval({ kind: "workflow", run_id: run.run_id,
            step_id: step.id, title: step.title || `Approvazione step ${step.id}`, actor: run.actor });
          run.status = "waiting_approval";
          run.pending_approval_id = approval.approval_id;
          run.history.push({ step: step.id, type: "approval", status: "waiting", approval_id: approval.approval_id, at: new Date().toISOString() });
          break;
        }
        if (step.type === "condition") {
          const value = step.condition.path.split(".").reduce((a, k) => a?.[k], run.context);
          const ok = "equals" in step.condition ? value === step.condition.equals : Boolean(value);
          run.history.push({ step: step.id, type: "condition", status: "completed", result: ok, at: new Date().toISOString() });
          run.current_step = ok ? (step.then || "end") : (step.else || "end");
          if (run.current_step === "end") run.status = "completed";
          continue;
        }
        // step tool con retry
        const maxAttempts = step.retry?.max_attempts || 1;
        let lastError = null, result = null;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          try {
            result = await this.invokeTool(step.tool, resolveTemplates(step.input || {}, run.context),
              { actor_type: "workflow", actor: run.actor, run_id: run.run_id,
                idempotency_key: `${run.run_id}:${step.id}` });
            if (result.status === "ok") { lastError = null; break; }
            lastError = new Error(result.data?.error || `tool status ${result.status}`);
          } catch (e) { lastError = e; }
        }
        if (lastError) throw lastError;
        run.context.steps[step.id] = result;
        run.history.push({ step: step.id, type: "tool", tool: step.tool, status: "completed", at: new Date().toISOString() });
        const idx = def.steps.indexOf(step);
        run.current_step = step.next || def.steps[idx + 1]?.id || "end";
        if (run.current_step === "end") run.status = "completed";
      } catch (e) {
        run.history.push({ step: step.id, type: step.type, status: "failed", error: e.message, at: new Date().toISOString() });
        await this.compensate(run, def);
        run.status = "failed";
        run.error = e.message;
      }
      this.store.save();
    }
    if (["completed", "failed"].includes(run.status)) run.finished_at = new Date().toISOString();
    this.store.save();
    this.bus.emit(`workflow.${run.status}`, { run_id: run.run_id, workflow_id: run.workflow_id });
    return run;
  }

  async compensate(run, def) {
    const completed = run.history.filter(h => h.status === "completed" && h.type === "tool").reverse();
    for (const entry of completed) {
      const step = def.steps.find(s => s.id === entry.step);
      if (!step?.compensate?.tool) continue;
      try {
        await this.invokeTool(step.compensate.tool, resolveTemplates(step.compensate.input || {}, run.context),
          { actor_type: "workflow", actor: run.actor, run_id: run.run_id,
            idempotency_key: `${run.run_id}:${step.id}:compensate`, compensation: true });
        run.history.push({ step: step.id, type: "compensation", status: "completed", at: new Date().toISOString() });
      } catch (e) {
        run.history.push({ step: step.id, type: "compensation", status: "failed", error: e.message, at: new Date().toISOString() });
      }
    }
  }

  async resumeAfterApproval(runId, approved) {
    const run = this.getRun(runId);
    if (!run || run.status !== "waiting_approval") return run;
    const def = this.store.data.workflows[run.workflow_id];
    const step = def.steps.find(s => s.id === run.current_step);
    run.history.push({ step: step.id, type: "approval", status: approved ? "approved" : "rejected", at: new Date().toISOString() });
    delete run.pending_approval_id;
    if (!approved) {
      await this.compensate(run, def);
      run.status = "failed"; run.error = "Approvazione rifiutata";
      run.finished_at = new Date().toISOString();
      this.store.save();
      return run;
    }
    const idx = def.steps.indexOf(step);
    run.current_step = step.next || def.steps[idx + 1]?.id || "end";
    run.status = run.current_step === "end" ? "completed" : "running";
    if (run.status === "completed") run.finished_at = new Date().toISOString();
    this.store.save();
    return run.status === "running" ? this.advance(run) : run;
  }

  pause(runId) {
    const run = this.getRun(runId);
    if (!run) throw new WorkflowError(`Run sconosciuta: ${runId}`);
    if (run.status === "running") run.status = "paused";
    this.store.save(); return run;
  }

  async resume(runId) {
    const run = this.getRun(runId);
    if (!run) throw new WorkflowError(`Run sconosciuta: ${runId}`);
    if (run.status === "paused") { run.status = "running"; return this.advance(run); }
    return run;
  }

  async replay(runId, actor) {
    const original = this.getRun(runId);
    if (!original) throw new WorkflowError(`Run sconosciuta: ${runId}`);
    return this.start(original.workflow_id, original.input, actor, runId);
  }
}
