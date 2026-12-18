// Shell modulare AetherOS: 7 sezioni separate, command palette Cmd+K.
const SECTIONS = [
  ["console", "🤖 Command & Agent Console"], ["studio", "🧭 Process Studio"],
  ["store", "🛍️ App Store"], ["workspaces", "🧩 Installed Apps"],
  ["tools", "🔧 Tool Catalog & Policy"], ["ops", "📟 Operations & Audit"],
  ["admin", "🔐 Admin & Secrets"],
];
let state = null, section = "console";
const $ = sel => document.querySelector(sel);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const key = () => $("#role-key").value;

async function api(path, options = {}) {
  const res = await fetch(path, { ...options, headers: { "Content-Type": "application/json", "x-api-key": key(), ...(options.headers || {}) } });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}
const post = (path, body = {}) => api(path, { method: "POST", body: JSON.stringify(body) });
async function refresh() { state = await api("/api/state"); render(); }
function notify(text, isError = false) {
  const el = document.createElement("div");
  el.className = "msg " + (isError ? "error" : "tool"); el.textContent = text;
  $("#view").prepend(el); setTimeout(() => el.remove(), 6000);
}
const act = fn => async () => { try { await fn(); await refresh(); } catch (e) { notify(e.message, true); } };

function renderNav() {
  $("#nav").innerHTML = SECTIONS.map(([id, label]) =>
    `<button data-section="${id}" class="${section === id ? "active" : ""}">${label}</button>`).join("");
  document.querySelectorAll("[data-section]").forEach(b => b.onclick = () => { section = b.dataset.section; render(); });
}

const views = {
  console() {
    return `<h1>Command & <span class="glow">Agent Console</span></h1>
    <p class="muted">Chat agentica con tool-calling sul broker. Senza provider: demo offline
    (<code>apps</code>, <code>tools</code>, <code>tool invoice.list {}</code>). Provider gratuito in Admin.</p>
    <div id="chat"></div>
    <form id="chat-form" class="row"><input id="chat-input" style="flex:1" placeholder="Messaggio o comando demo…">
    <button class="primary">Invia</button></form>`;
  },
  studio() {
    const defs = state.workflows.map(w => `<div class="card"><h3>${esc(w.name)}</h3>
      <span class="badge">${esc(w.id)}</span> <span class="muted">${w.steps.map(s => esc(s.id)).join(" → ")}</span>
      <label>Input JSON<textarea id="input-${w.id}" rows="2">{"customer":"Acme Srl","amount":1200}</textarea></label>
      <button class="primary" data-start="${w.id}">▶ Start</button></div>`).join("");
    return `<h1>Process <span class="glow">Studio</span></h1>
      <div class="grid">${defs || '<div class="empty">Nessun workflow: installa la sample app o definiscine uno.</div>'}</div>
      <h2>Definisci workflow (JSON)</h2>
      <textarea id="wf-json" rows="9" placeholder='{"id":"mio-flow","name":"Mio flow","steps":[{"id":"s1","type":"approval","title":"Ok?"}]}'></textarea>
      <p><button class="primary" id="wf-define">Definisci</button></p>
      <h2>Runs</h2>${runsTable()}`;
  },
  store() {
    const apps = state.apps.map(a => `<div class="card"><h3>${esc(a.manifest.icon || "◆")} ${esc(a.manifest.name)}</h3>
      <span class="badge ${a.status === "enabled" ? "ok" : "warn"}">${a.status}</span>
      <span class="badge">v${esc(a.manifest.version)}</span> <span class="badge pink">${esc(a.manifest.category)}</span>
      <p>${esc(a.manifest.description)}</p>
      <p class="muted">Permessi: ${a.manifest.permissions_required.map(esc).join(", ") || "—"}<br>
      Tool: ${a.manifest.tools.map(t => esc(t.name)).join(", ")}</p>
      <div class="row">
        ${a.status !== "enabled" ? `<button data-lifecycle="${a.manifest.id}:enable">Abilita</button>` : ""}
        ${a.status === "enabled" ? `<button data-lifecycle="${a.manifest.id}:drain">Draining</button><button data-lifecycle="${a.manifest.id}:disable">Disabilita</button>` : ""}
        <button class="danger" data-lifecycle="${a.manifest.id}:uninstall">Rimuovi</button>
      </div></div>`).join("");
    return `<h1>App <span class="glow">Store</span></h1>
      <div class="row"><button class="primary" id="install-sample">⬇ Installa sample app Invoice Flow</button>
      <label style="flex:1">Bundle JSON (manifest + handler_code)<input type="file" id="bundle-file" accept=".json"></label></div>
      <p class="muted">Lifecycle: installed → enabled → draining → disabled → uninstalled. Manifest validato all'installazione.</p>
      <div class="grid">${apps || '<div class="empty">Nessuna app installata.</div>'}</div>`;
  },
  workspaces() {
    const enabled = state.apps.filter(a => a.status === "enabled");
    if (!enabled.length) return `<h1>Installed Apps</h1><div class="empty">Nessuna app abilitata: vai nell'App Store.</div>`;
    return `<h1>Installed Apps <span class="glow">Workspaces</span></h1>` + enabled.map(a => `
      <section class="card" style="margin-bottom:16px"><h2>${esc(a.manifest.icon || "◆")} ${esc(a.manifest.name)}</h2>
      ${a.manifest.ui_contributions.map(ui => `<p><span class="badge">${esc(ui.slot)}</span> <strong>${esc(ui.title)}</strong>
        <span class="muted">${esc(ui.description || "")}</span></p>`).join("")}
      <div class="row">${a.manifest.tools.map(t =>
        `<button data-tool-run="${esc(t.name)}">🔧 ${esc(t.name)}</button>`).join("")}</div>
      <pre id="ws-out-${a.manifest.id}"></pre></section>`).join("");
  },
  tools() {
    return `<h1>Tool Catalog & <span class="glow">Policy Lab</span></h1>
      <input id="tool-q" placeholder="Cerca tool…" style="width:100%;margin-bottom:14px">
      <div class="grid" id="tool-grid">${toolCards(state.tools)}</div>
      <h2>Playground</h2>
      <label>Tool<input id="pg-tool" placeholder="invoice.create"></label>
      <label>Input JSON<textarea id="pg-input" rows="3">{"customer":"Acme Srl","amount":1200}</textarea></label>
      <label>Idempotency key<input id="pg-idem" placeholder="opzionale"></label>
      <div class="row"><button id="pg-dry">Dry-run</button><button class="primary" id="pg-run">Invoca</button></div>
      <pre id="pg-out"></pre>
      <p class="muted">Policy: viewer=read, agent=read/write, operator=+external, admin=tutto;
      destructive e requires_approval passano da approvazione umana.</p>`;
  },
  ops() {
    const approvals = state.approvals.filter(a => a.status === "pending").map(a => `
      <div class="card"><h3>${esc(a.title)}</h3><span class="badge warn">pending</span>
      <span class="muted">${esc(a.kind)} · da ${esc(a.actor)}</span>
      <div class="row"><button class="primary" data-approve="${a.approval_id}">Approva</button>
      <button class="danger" data-reject="${a.approval_id}">Rifiuta</button></div></div>`).join("");
    return `<h1>Operations, Runs & <span class="glow">Audit</span></h1>
      <h2>Approvazioni pendenti</h2><div class="grid">${approvals || '<div class="empty">Nessuna approvazione pendente.</div>'}</div>
      <h2>Runs</h2>${runsTable()}
      <h2>Audit trail (append-only)</h2>
      <pre>${state.audit.slice(-40).map(a => `#${a.seq} ${a.at} ${a.type} ${a.tool || a.app_id || ""} by ${a.actor || ""}`).join("\n") || "vuoto"}</pre>
      <h2>Outbox eventi</h2><pre>${state.outbox.slice(-20).map(e => `${e.at} ${e.topic}`).join("\n") || "vuota"}</pre>`;
  },
  admin() {
    const p = JSON.parse(localStorage.getItem("aether-provider") || "{}");
    return `<h1>Admin, Identities & <span class="glow">Secrets</span></h1>
      <div class="card"><h3>Identità corrente</h3><p>${esc(state.actor)} · ruolo <span class="badge">${esc(state.role)}</span></p>
      <p class="muted">Chiavi dev locali: aether-admin-dev / operator / agent / viewer (selettore in alto).
      In produzione: OIDC/JWT utenti, mTLS/API key agenti, vault segreti scoped per app. TODO documentato in ADR.</p></div>
      <div class="card" style="margin-top:16px"><h3>Provider LLM (gratuito)</h3>
      <label>Base URL<input id="llm-base" value="${esc(p.base_url || "")}" placeholder="http://localhost:11434/v1 (Ollama)"></label>
      <label>Modello<input id="llm-model" value="${esc(p.model || "")}" placeholder="llama3.1 / modello :free"></label>
      <label>Chiave API<input id="llm-key" type="password" placeholder="solo locale, mai nel repo"></label>
      <button class="primary" id="llm-save">Salva provider</button>
      <p class="muted">Preset gratuiti: Ollama http://localhost:11434/v1 · OpenRouter https://openrouter.ai/api/v1 ·
      Groq https://api.groq.com/openai/v1 · Gemini https://generativelanguage.googleapis.com/v1beta/openai</p></div>`;
  },
};

function toolCards(tools) {
  return tools.map(t => `<div class="card"><h3>🔧 ${esc(t.name)}</h3>
    <span class="badge ${t.side_effects === "destructive" ? "pink" : ""}">${t.side_effects}</span>
    ${t.requires_approval ? '<span class="badge warn">approval</span>' : ""}
    <span class="muted">${esc(t.app_id || "")}</span><p>${esc(t.description)}</p>
    <pre>${esc(JSON.stringify(t.input_schema, null, 1))}</pre></div>`).join("");
}
function runsTable() {
  if (!state.runs.length) return '<div class="empty">Nessuna run.</div>';
  return `<table><tr><th>Run</th><th>Workflow</th><th>Stato</th><th>Step</th><th>Azioni</th></tr>
  ${state.runs.slice().reverse().map(r => `<tr><td>${r.run_id.slice(0, 8)}</td><td>${esc(r.workflow_id)}</td>
    <td><span class="badge ${r.status === "completed" ? "ok" : r.status === "failed" ? "pink" : "warn"}">${r.status}</span></td>
    <td>${esc(r.current_step || "—")}</td>
    <td><button data-run="${r.run_id}:pause">Pausa</button> <button data-run="${r.run_id}:resume">Riprendi</button>
    <button data-run="${r.run_id}:replay">Replay</button></td></tr>
    <tr><td colspan="5"><pre>${esc(JSON.stringify(r.history, null, 1))}</pre></td></tr>`).join("")}</table>`;
}

function bind() {
  document.querySelectorAll("[data-lifecycle]").forEach(b => b.onclick = act(async () => {
    const [id, action] = b.dataset.lifecycle.split(":");
    await post(`/api/store/apps/${id}/${action}`);
  }));
  document.querySelectorAll("[data-approve]").forEach(b => b.onclick = act(() =>
    post(`/api/approvals/${b.dataset.approve}/resolve`, { approved: true })));
  document.querySelectorAll("[data-reject]").forEach(b => b.onclick = act(() =>
    post(`/api/approvals/${b.dataset.reject}/resolve`, { approved: false })));
  document.querySelectorAll("[data-run]").forEach(b => b.onclick = act(async () => {
    const [id, action] = b.dataset.run.split(":");
    await post(`/api/workflows/runs/${id}/${action}`);
  }));
  document.querySelectorAll("[data-start]").forEach(b => b.onclick = act(async () => {
    const input = JSON.parse(document.getElementById(`input-${b.dataset.start}`).value || "{}");
    const { run } = await post("/api/workflows/start", { workflow_id: b.dataset.start, input });
    notify(`Run ${run.run_id.slice(0, 8)}: ${run.status}`);
  }));
  document.querySelectorAll("[data-tool-run]").forEach(b => b.onclick = async () => {
    section = "tools"; render();
    $("#pg-tool").value = b.dataset.toolRun;
  });
  const sample = $("#install-sample");
  if (sample) sample.onclick = act(async () => { await post("/api/store/install-sample"); notify("Invoice Flow installata e abilitata"); });
  const bundleFile = $("#bundle-file");
  if (bundleFile) bundleFile.onchange = act(async () => {
    const bundle = JSON.parse(await bundleFile.files[0].text());
    await post("/api/store/install", { bundle });
  });
  const define = $("#wf-define");
  if (define) define.onclick = act(async () =>
    post("/api/workflows/define", { workflow: JSON.parse($("#wf-json").value) }));
  const chatForm = $("#chat-form");
  if (chatForm) chatForm.onsubmit = async ev => {
    ev.preventDefault();
    const message = $("#chat-input").value.trim(); if (!message) return;
    $("#chat-input").value = "";
    const add = (role, text) => { const d = document.createElement("div"); d.className = "msg " + role; d.textContent = text; $("#chat").appendChild(d); };
    add("user", message);
    try {
      const provider = JSON.parse(localStorage.getItem("aether-provider") || "null");
      const data = await post("/api/agent/chat", { message, provider });
      data.tool_events.forEach(t => add("tool", `🔧 ${t.tool} → ${JSON.stringify(t.result.data ?? t.result)}`));
      add("assistant", data.reply);
      state = await api("/api/state");
    } catch (e) { add("error", e.message); }
  };
  const pgRun = async dry => {
    try {
      const result = await post("/api/tools/invoke", { tool: $("#pg-tool").value.trim(),
        input: JSON.parse($("#pg-input").value || "{}"), dry_run: dry,
        idempotency_key: $("#pg-idem").value || undefined, actor_type: "human" });
      $("#pg-out").textContent = JSON.stringify(result, null, 2);
      state = await api("/api/state");
    } catch (e) { $("#pg-out").textContent = "Errore: " + e.message; }
  };
  if ($("#pg-run")) { $("#pg-run").onclick = () => pgRun(false); $("#pg-dry").onclick = () => pgRun(true); }
  if ($("#tool-q")) $("#tool-q").oninput = async ev => {
    const { tools } = await api("/api/tools?q=" + encodeURIComponent(ev.target.value));
    $("#tool-grid").innerHTML = toolCards(tools);
  };
  if ($("#llm-save")) $("#llm-save").onclick = () => {
    localStorage.setItem("aether-provider", JSON.stringify(
      { base_url: $("#llm-base").value, model: $("#llm-model").value, api_key: $("#llm-key").value }));
    notify("Provider salvato in locale");
  };
}

function render() { renderNav(); $("#view").innerHTML = views[section](); bind(); }
$("#role-key").onchange = () => refresh().catch(e => notify(e.message, true));

// Command palette Cmd+K
function paletteItems() {
  return [...SECTIONS.map(([id, label]) => ({ label, go: () => { section = id; render(); } })),
          ...state.tools.map(t => ({ label: "🔧 " + t.name, go: () => { section = "tools"; render(); $("#pg-tool").value = t.name; } })),
          ...state.apps.map(a => ({ label: "🧩 " + a.manifest.name, go: () => { section = "workspaces"; render(); } }))];
}
function openPalette() {
  $("#palette").hidden = false; $("#palette-input").value = ""; $("#palette-input").focus();
  const draw = q => {
    const items = paletteItems().filter(i => i.label.toLowerCase().includes(q.toLowerCase()));
    $("#palette-results").innerHTML = items.map((i, n) => `<button data-pal="${n}">${esc(i.label)}</button>`).join("");
    document.querySelectorAll("[data-pal]").forEach(b => b.onclick = () => { $("#palette").hidden = true; items[+b.dataset.pal].go(); });
  };
  draw("");
  $("#palette-input").oninput = ev => draw(ev.target.value);
}
$("#palette-btn").onclick = openPalette;
document.addEventListener("keydown", ev => {
  if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "k") { ev.preventDefault(); openPalette(); }
  if (ev.key === "Escape") $("#palette").hidden = true;
});

refresh().catch(e => { $("#view").innerHTML = `<div class="empty">Gateway non raggiungibile: ${esc(e.message)}</div>`; });
