# Infra AetherOS
- **Locale (vertical slice)**: nessun docker, `node apps/gateway/src/server.js`,
  stato in `data/` (JSON + audit JSONL).
- **Production target**: `docker-compose.yml` con gateway, PostgreSQL
  (store + transactional outbox) e NATS JetStream (event bus). Migrazione:
  implementare Store su Postgres e relay outbox→NATS mantenendo i contratti.
- Kubernetes: un deployment per bounded context (gateway, registry,
  workflow-engine) quando i moduli diventano servizi separati. TODO manifest.
