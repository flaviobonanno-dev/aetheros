# AetherOS

Software distribuito, modulare e **agent-first** per l'automazione
procedurale aziendale: App Store interno per app custom, Tool Broker con
tool-calling governato (idempotenza, dry-run, approvazioni, audit),
motore workflow human-in-the-loop e UI con sezioni separate per dominio.

## Quickstart (zero dipendenze, Node ≥ 22)

```bash
node apps/gateway/src/server.js     # oppure: npm start
# apri http://127.0.0.1:8787
```

Chiavi dev locali (selettore ruolo in alto nella GUI):
`aether-admin-dev`, `aether-operator-dev`, `aether-agent-dev`, `aether-viewer-dev`.
Header API: `x-api-key`. Stato persistente in `data/` (cancellabile).

Primo giro consigliato:
1. **App Store** → *Installa sample app Invoice Flow* (installa, abilita,
   registra tool + workflow).
2. **Command & Agent Console** → scrivi `tools` poi
   `tool invoice.create {"customer":"Acme","amount":1200,"idempotency_key":"k1"}`.
3. **Process Studio** → Start su *Approvazione fattura*.
4. **Operations & Audit** → approva il gate umano, guarda run e audit trail.
5. **Tool Catalog** → playground con dry-run su `invoice.approve`.

## Le 7 sezioni UI

Command & Agent Console · Process Studio · App Store · Installed Apps
Workspaces · Tool Catalog & Policy Lab · Operations/Runs/Audit ·
Admin/Identities/Secrets. Command palette con **Cmd+K**.

## Come creare e installare la tua prima app

Un'app è un bundle JSON `{ manifest, handler_code }`:

```json
{
  "manifest": {
    "id": "mia-app", "version": "1.0.0", "name": "Mia App",
    "description": "Cosa fa", "category": "custom", "icon": "◆",
    "permissions_required": ["dati:read"],
    "ui_contributions": [
      {"slot": "nav_item", "title": "Mia App"},
      {"slot": "workspace_view", "title": "Mia App", "description": "Vista principale"}
    ],
    "tools": [{
      "name": "mia-app.ping", "description": "Risponde pong",
      "input_schema": {"type": "object", "properties": {}},
      "output_schema": {"type": "object", "properties": {"pong": {"type": "boolean"}}},
      "side_effects": "read", "requires_approval": false, "idempotency_key_required": false
    }],
    "workflow_hooks": []
  },
  "handler_code": "function register(api){ api.tool('mia-app.ping', () => ({pong:true})); }"
}
```

Installa dall'App Store (upload bundle JSON) o via API:
`POST /api/store/install` con `{ "bundle": { ... } }`, poi abilita con
`POST /api/store/apps/mia-app/enable`. Gli handler girano in sandbox
`node:vm` (niente `require`/`process`), ricevono `(input, ctx)` con
`ctx.state` persistente per app, `ctx.actor`, `ctx.trace_id`.
Esempio completo: `examples/sample-app-invoice-flow/`.
SDK dichiarativo in `packages/sdk`, contratti in `packages/schemas`.

`side_effects`: `read|write|external|destructive`. I tool `destructive` o
con `requires_approval: true` non eseguono finché un umano non approva.
Ruoli: viewer=read, agent=read/write, operator=+external, admin=tutto.

## Come collegare un LLM/agente ai tool

Provider OpenAI-compatibili, gratuiti per primi — configura in **Admin**
(base URL + modello + chiave, salvati solo nel browser) oppure via env
`AETHER_LLM_BASE_URL`, `AETHER_LLM_MODEL`, `AETHER_LLM_API_KEY`:

| Provider | Base URL | Note |
|---|---|---|
| Ollama | `http://localhost:11434/v1` | locale, gratuito |
| OpenRouter | `https://openrouter.ai/api/v1` | modelli `:free` |
| Groq | `https://api.groq.com/openai/v1` | free tier |
| Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | free tier |

L'agente riceve i tool del broker in formato function-calling
(`registry.list_apps`, `tools.search`, `tools.describe`, tool delle app,
`approvals.request`, `workflows.start`) e ogni invocazione passa da
RBAC, idempotenza, approval gate e audit. Senza provider, la console
gira in **modalità demo deterministica** offline.

API tool diretta:

```bash
curl -X POST localhost:8787/api/tools/invoke -H 'x-api-key: aether-agent-dev' \
  -H 'Content-Type: application/json' \
  -d '{"tool":"invoice.create","input":{"customer":"Acme","amount":1200},
       "actor_type":"agent","idempotency_key":"k1"}'
# → {"status":"ok","data":{...},"artifacts":[],"warnings":[],
#    "next_suggested_tools":[],"trace_id":"..."}
```

## Workflow

Step `tool` (con `retry.max_attempts` e `compensate`), `approval`
(gate umano), `condition` (branching). Template `{{input.x}}` e
`{{steps.<id>.data.y}}`. API: `workflows.define/start`, run
`pause|resume|replay|step`. Vedi `examples/sample-app-invoice-flow/workflow.json`.

## Struttura e test

```
apps/web            shell modulare (7 sezioni, Cmd+K, design token CSS)
apps/gateway        API gateway, auth/RBAC, tool broker, agent console
services/registry   manifest, lifecycle, sandbox
services/workflow-engine  state machine procedurale
packages/sdk        helper defineApp/defineTool/defineWorkflow + tipi
packages/schemas    validazione contratti
examples/           sample app installabile
infra/              docker-compose target production
docs/ADR-001        piano architetturale e trade-off
```

```bash
npm test     # node --test: schema, idempotenza, RBAC, workflow, lifecycle
npm run smoke  # end-to-end scriptato del vertical slice
```

Limiti noti e TODO di produzione: vedi `docs/ADR-001-architecture.md`.
