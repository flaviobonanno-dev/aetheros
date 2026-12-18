// Plugin & App Registry: manifest validati, lifecycle, sandbox node:vm.
// TODO(production): manifest firmati (Ed25519), artefatti OCI/S3, sandbox
// processo/container separato — contratto: install(bundle) resta identico.
import vm from "node:vm";
import { validateManifest } from "../../../packages/schemas/src/index.js";

export const LIFECYCLE = ["installed", "enabled", "draining", "disabled", "uninstalled"];
const TRANSITIONS = {
  installed: ["enabled", "uninstalled"],
  enabled: ["draining", "disabled", "uninstalled"],
  draining: ["disabled", "enabled"],
  disabled: ["enabled", "uninstalled"],
  uninstalled: [],
};

export class RegistryError extends Error {}

function loadHandlers(appId, handlerCode) {
  const tools = {};
  const api = { tool: (name, fn) => { tools[name] = fn; } };
  const sandbox = { api, console: { log: (...a) => console.log(`[app:${appId}]`, ...a) },
                    Date, Math, JSON, Promise, setTimeout: undefined, process: undefined, require: undefined };
  vm.createContext(sandbox);
  // handler_code definisce register(api) oppure assegna module.exports
  const script = new vm.Script(`"use strict"; const module = { exports: {} };\n${handlerCode}\n;({ register: typeof register !== "undefined" ? register : null, exports: module.exports })`);
  const loaded = script.runInContext(sandbox, { timeout: 1000 });
  if (loaded.register) loaded.register(api);
  else Object.assign(tools, loaded.exports);
  return tools;
}

export class AppRegistry {
  constructor(store, bus) { this.store = store; this.bus = bus; this.handlers = new Map(); this.rehydrate(); }

  rehydrate() {
    for (const app of Object.values(this.store.data.apps)) {
      if (app.status === "uninstalled") continue;
      try { this.handlers.set(app.manifest.id, loadHandlers(app.manifest.id, app.handler_code)); }
      catch (e) { app.health = `handler error: ${e.message}`; }
    }
  }

  install(bundle, actor) {
    const errors = validateManifest(bundle?.manifest);
    if (errors.length) throw new RegistryError(`Manifest non valido: ${errors.join("; ")}`);
    if (typeof bundle.handler_code !== "string" || !bundle.handler_code.trim())
      throw new RegistryError("bundle.handler_code: codice handler richiesto");
    const { manifest } = bundle;
    const handlers = loadHandlers(manifest.id, bundle.handler_code);
    const missing = manifest.tools.filter(t => typeof handlers[t.name] !== "function").map(t => t.name);
    if (missing.length) throw new RegistryError(`Handler mancanti per tool: ${missing.join(", ")}`);
    const existing = this.store.data.apps[manifest.id];
    const app = { manifest, handler_code: bundle.handler_code, status: "installed",
                  health: "ok", installed_by: actor, installed_at: new Date().toISOString(),
                  previous_version: existing?.manifest.version || null };
    this.store.data.apps[manifest.id] = app;
    this.store.data.app_state[manifest.id] ??= {};
    this.handlers.set(manifest.id, handlers);
    this.store.save();
    this.bus.emit("app.installed", { app_id: manifest.id, version: manifest.version, actor });
    return this.publicApp(app);
  }

  transition(appId, to, actor) {
    const app = this.store.data.apps[appId];
    if (!app) throw new RegistryError(`App sconosciuta: ${appId}`);
    if (!TRANSITIONS[app.status].includes(to))
      throw new RegistryError(`Transizione ${app.status} -> ${to} non consentita`);
    app.status = to;
    if (to === "uninstalled") this.handlers.delete(appId);
    if (to === "enabled" && !this.handlers.has(appId))
      this.handlers.set(appId, loadHandlers(appId, app.handler_code));
    this.store.save();
    this.bus.emit(`app.${to}`, { app_id: appId, actor });
    return this.publicApp(app);
  }

  publicApp(app) {
    const { handler_code, ...rest } = app;
    return { ...rest, tools: app.manifest.tools };
  }

  list() { return Object.values(this.store.data.apps).map(a => this.publicApp(a)); }

  enabledApps() { return Object.values(this.store.data.apps).filter(a => a.status === "enabled"); }

  findTool(toolName) {
    for (const app of this.enabledApps()) {
      const tool = app.manifest.tools.find(t => t.name === toolName);
      if (tool) return { app, tool, handler: this.handlers.get(app.manifest.id)?.[toolName] };
    }
    return null;
  }

  allTools() {
    return this.enabledApps().flatMap(app => app.manifest.tools.map(t => ({ ...t, app_id: app.manifest.id })));
  }
}
