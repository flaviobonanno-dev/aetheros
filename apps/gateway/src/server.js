// Control Plane / API Gateway: auth, RBAC, rate limit, routing, static web shell.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Store } from "./store.js";
import { EventBus } from "./eventbus.js";
import { authenticate, canManageApps } from "./auth.js";
import { ToolBroker, BrokerError } from "./broker.js";
import { agentChat } from "./agent.js";
import { AppRegistry, RegistryError } from "../../../services/registry/src/registry.js";
import { WorkflowEngine, WorkflowError } from "../../../services/workflow-engine/src/engine.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const WEB = path.join(ROOT, "apps/web/public");
const SAMPLE = path.join(ROOT, "examples/sample-app-invoice-flow");

export function createGateway({ dataDir = process.env.AETHER_DATA || path.join(ROOT, "data") } = {}) {
  const store = new Store(dataDir);
  const bus = new EventBus(store);
  const registry = new AppRegistry(store, bus);
  const broker = new ToolBroker(store, bus, registry);
  const workflows = new WorkflowEngine(store, bus,
    // Step tool pre-approvati dalla definizione del workflow: il gate umano è lo step "approval" esplicito.
    (tool, input, opts) => broker.invoke(tool, input, { ...opts, role: "operator", approved: true }),
    req => broker.requestApproval(req));
  broker.onApprovalResolved = (runId, approved) => workflows.resumeAfterApproval(runId, approved);
  const rate = new Map();

  function rateLimited(key) {
    const now = Date.now();
    const hits = (rate.get(key) || []).filter(t => now - t < 60_000);
    hits.push(now); rate.set(key, hits);
    return hits.length > 240;
  }

  async function route(req, res, url, body) {
    const send = (code, payload) => {
      res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(payload));
    };
    if (url.pathname === "/api/health") return send(200, { status: "UP", service: "aetheros-gateway" });
    const auth = authenticate(req);
    if (!auth) return send(401, { error: "API key mancante o non valida (header x-api-key)" });
    if (rateLimited(req.headers["x-api-key"])) return send(429, { error: "Rate limit superato" });
    const { actor, role } = auth;
    const p = url.pathname;

    if (p === "/api/state" && req.method === "GET") return send(200, {
      actor, role, apps: registry.list(), tools: broker.searchTools(),
      approvals: Object.values(store.data.approvals),
      workflows: workflows.listDefinitions(), runs: workflows.listRuns(),
      audit: store.data.audit.slice(-200), outbox: store.data.outbox.slice(-100),
    });
    if (p === "/api/store/install" && req.method === "POST") {
      if (!canManageApps(role)) return send(403, { error: "Ruolo non autorizzato a installare app" });
      const app = registry.install(body.bundle, actor);
      store.audit({ type: "app.installed", app_id: app.manifest.id, actor });
      return send(201, { app });
    }
    if (p === "/api/store/install-sample" && req.method === "POST") {
      if (!canManageApps(role)) return send(403, { error: "Ruolo non autorizzato a installare app" });
      const manifest = JSON.parse(fs.readFileSync(path.join(SAMPLE, "app.manifest.json"), "utf8"));
      const handler_code = fs.readFileSync(path.join(SAMPLE, "handler.js"), "utf8");
      const app = registry.install({ manifest, handler_code }, actor);
      registry.transition(app.manifest.id, "enabled", actor);
      // Workflow di esempio definito insieme all'app
      const wf = JSON.parse(fs.readFileSync(path.join(SAMPLE, "workflow.json"), "utf8"));
      workflows.define(wf, actor);
      store.audit({ type: "app.installed", app_id: app.manifest.id, actor, sample: true });
      return send(201, { app: registry.list().find(a => a.manifest.id === app.manifest.id), workflow: wf });
    }
    const lifecycle = p.match(/^\/api\/store\/apps\/([\w-]+)\/(enable|disable|drain|uninstall)$/);
    if (lifecycle && req.method === "POST") {
      if (!canManageApps(role)) return send(403, { error: "Ruolo non autorizzato" });
      const to = { enable: "enabled", disable: "disabled", drain: "draining", uninstall: "uninstalled" }[lifecycle[2]];
      return send(200, { app: registry.transition(lifecycle[1], to, actor) });
    }
    if (p === "/api/tools" && req.method === "GET")
      return send(200, { tools: broker.searchTools(url.searchParams.get("q") || "") });
    if (p === "/api/tools/invoke" && req.method === "POST") {
      const result = await broker.invoke(body.tool, body.input || {}, {
        actor, role, actor_type: body.actor_type || "human",
        idempotency_key: body.idempotency_key, dry_run: Boolean(body.dry_run), run_id: body.run_id });
      return send(200, result);
    }
    if (p === "/api/approvals" && req.method === "GET")
      return send(200, { approvals: Object.values(store.data.approvals) });
    const resolve = p.match(/^\/api\/approvals\/([\w-]+)\/resolve$/);
    if (resolve && req.method === "POST")
      return send(200, await broker.resolveApproval(resolve[1], Boolean(body.approved), actor, role));
    if (p === "/api/workflows/define" && req.method === "POST")
      return send(201, { workflow: workflows.define(body.workflow, actor) });
    if (p === "/api/workflows/start" && req.method === "POST")
      return send(201, { run: await workflows.start(body.workflow_id, body.input || {}, actor) });
    const wfAction = p.match(/^\/api\/workflows\/runs\/([\w-]+)\/(pause|resume|replay|step)$/);
    if (wfAction && req.method === "POST") {
      const [, runId, action] = wfAction;
      if (action === "pause") return send(200, { run: workflows.pause(runId) });
      if (action === "resume") return send(200, { run: await workflows.resume(runId) });
      if (action === "replay") return send(201, { run: await workflows.replay(runId, actor) });
      const run = workflows.getRun(runId); // step = avanza se in pausa/running
      if (!run) return send(404, { error: "Run sconosciuta" });
      if (run.status === "paused") run.status = "running";
      return send(200, { run: await workflows.advance(run) });
    }
    if (p === "/api/agent/chat" && req.method === "POST") {
      const provider = body.provider || (process.env.AETHER_LLM_BASE_URL
        ? { base_url: process.env.AETHER_LLM_BASE_URL, api_key: process.env.AETHER_LLM_API_KEY,
            model: process.env.AETHER_LLM_MODEL } : null);
      return send(200, await agentChat(broker, { message: body.message, provider, actor, role }));
    }
    if (p === "/api/audit" && req.method === "GET") return send(200, { audit: store.data.audit });
    return send(404, { error: `Route sconosciuta: ${req.method} ${p}` });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    try {
      if (url.pathname.startsWith("/api/")) {
        let body = {};
        if (req.method === "POST") {
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
        }
        return await route(req, res, url, body);
      }
      const name = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      const file = path.join(WEB, name);
      if (!file.startsWith(WEB) || !fs.existsSync(file)) { res.writeHead(404); return res.end("not found"); }
      const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript" };
      res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" });
      res.end(fs.readFileSync(file));
    } catch (e) {
      const status = e instanceof BrokerError ? e.status
        : e instanceof RegistryError || e instanceof WorkflowError ? 400 : 500;
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: e.message }));
    }
  });
  return { server, store, registry, broker, workflows };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8787);
  createGateway().server.listen(port, () =>
    console.log(`AetherOS gateway+web: http://127.0.0.1:${port}  (dev key: aether-admin-dev)`));
}
