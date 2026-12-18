# ADR-001 — Architettura AetherOS

## Contesto e decisione
Software distribuito modulare, agent-first, per automazione procedurale.
Decisione: **TypeScript/Node 24 con zero dipendenze runtime nel vertical
slice** (node:http, fetch nativo, node:test, sandbox node:vm), frontend
vanilla ES modules servito staticamente, tipi via `.d.ts` nei packages.
Motivazione: il slice deve girare ovunque senza `npm install`, la logica di
business vive una sola volta dietro il Tool Broker (UI e agenti la condividono),
e ogni bounded context è già separato in moduli sostituibili con servizi veri.

## Bounded context
- **Control Plane / Gateway** (`apps/gateway`): auth API key + RBAC
  (admin/operator/agent/viewer), rate limit, routing, audit.
- **Registry** (`services/registry`): manifest validati, lifecycle
  installed→enabled→draining→disabled→uninstalled, handler in sandbox vm.
- **Tool Broker** (`apps/gateway/src/broker.js`): discovery
  (registry.list_apps, tools.search/describe), invoke con idempotenza,
  dry-run, approval gate, policy per side_effects, envelope strutturata.
- **Workflow Engine** (`services/workflow-engine`): step tool/approval/
  condition, retry, compensazioni Saga, pause/resume/replay.
- **Event Bus + Outbox**: in-process con outbox persistita; stesso contratto
  `emit(topic,payload)` verso NATS/Kafka in produzione.
- **Observability/Audit**: audit append-only JSONL + trace_id per invocazione.

## Flusso critico (vertical slice)
```
App Store UI ──install bundle──▶ Registry (valida manifest, sandbox handler)
                                      │ tool registrati
Agente/LLM ──tools.invoke──▶ Broker ──┤ RBAC · idempotenza · dry-run
                                      │ requires_approval/destructive
                                      ▼
                              Approval pendente ──resolve──▶ esecuzione
Workflow ──step tool──▶ Broker        step approval ──▶ gate umano ──▶ resume
Ogni invocazione/transizione ──▶ Audit append-only + Outbox eventi ──▶ UI Operations
```

## Trade-off e TODO espliciti (contratti già stabili)
- Store JSON locale → **PostgreSQL + transactional outbox** (interfaccia Store invariata).
- Sandbox `node:vm` in-process → **processo/container isolato per app**,
  manifest firmati Ed25519, artefatti OCI/S3 (contratto install(bundle) invariato).
- Auth API key dev → **OIDC/JWT utenti, mTLS agenti, vault segreti scoped**.
- Workflow engine in-process → **Temporal/BullMQ**, timer SLA, DLQ con retry policy.
- Event bus locale → **NATS/Kafka/Redis Streams** via relay outbox.
- UI slot dichiarativi renderizzati dalla shell → Module Federation/Web Components
  per UI custom complesse delle app (slot e permessi già nel manifest).
- Observability: log strutturati → OpenTelemetry tracing/metriche per app/tool.
- MCP: il broker espone già discovery+invoke con JSON Schema; TODO adapter MCP
  (tools/list, tools/call) sopra le stesse funzioni.
