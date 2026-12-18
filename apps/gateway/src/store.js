// Store JSON persistente per il vertical slice (atomico via rename).
// TODO(production): PostgreSQL + transactional outbox; interfaccia invariata.
import fs from "node:fs";
import path from "node:path";

export class Store {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, "state.json");
    this.auditFile = path.join(dir, "audit.jsonl");
    this.data = { apps: {}, app_state: {}, approvals: {}, workflows: {}, runs: {},
                  idempotency: {}, audit: [], outbox: [] };
    if (fs.existsSync(this.file)) {
      try { Object.assign(this.data, JSON.parse(fs.readFileSync(this.file, "utf8"))); } catch { /* stato corrotto: riparte pulito */ }
    }
  }
  save() {
    const tmp = this.file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }
  audit(entry) {
    const record = { seq: this.data.audit.length + 1, at: new Date().toISOString(), ...entry };
    this.data.audit.push(record);
    fs.appendFileSync(this.auditFile, JSON.stringify(record) + "\n"); // append-only
    this.save();
    return record;
  }
}
