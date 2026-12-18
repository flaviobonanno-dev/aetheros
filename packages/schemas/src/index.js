// Validazione contratti AetherOS: sottoinsieme JSON Schema scritto a mano,
// zero dipendenze. Supporta type/required/properties/items/enum/minimum/minLength.
export const SIDE_EFFECTS = ["read", "write", "external", "destructive"];
export const UI_SLOTS = ["nav_item", "workspace_view", "dashboard_widget", "settings_tab", "drawer_inspector"];
const ID_RE = /^[a-z0-9][a-z0-9_-]*$/;
const VERSION_RE = /^\d+\.\d+\.\d+$/;

export function validateAgainstSchema(schema, value, path = "$") {
  const errors = [];
  if (!schema || typeof schema !== "object") return errors;
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${path}: valore non in enum`);
  const type = schema.type;
  if (type === "object") {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return [`${path}: atteso object`];
    for (const key of schema.required || []) if (!(key in value)) errors.push(`${path}.${key}: obbligatorio`);
    for (const [key, sub] of Object.entries(schema.properties || {}))
      if (key in value) errors.push(...validateAgainstSchema(sub, value[key], `${path}.${key}`));
  } else if (type === "array") {
    if (!Array.isArray(value)) return [`${path}: atteso array`];
    value.forEach((item, i) => errors.push(...validateAgainstSchema(schema.items || {}, item, `${path}[${i}]`)));
  } else if (type === "string") {
    if (typeof value !== "string") errors.push(`${path}: atteso string`);
    else if (schema.minLength && value.length < schema.minLength) errors.push(`${path}: troppo corto`);
  } else if (type === "number" || type === "integer") {
    if (typeof value !== "number" || (type === "integer" && !Number.isInteger(value))) errors.push(`${path}: atteso ${type}`);
    else if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path}: sotto il minimo ${schema.minimum}`);
  } else if (type === "boolean" && typeof value !== "boolean") errors.push(`${path}: atteso boolean`);
  return errors;
}

export function validateTool(tool, path = "tool") {
  const errors = [];
  if (!tool?.name || !/^[a-z0-9_.-]+$/i.test(tool.name)) errors.push(`${path}.name: nome tool non valido`);
  if (!tool?.description) errors.push(`${path}.description: obbligatoria`);
  if (!SIDE_EFFECTS.includes(tool?.side_effects)) errors.push(`${path}.side_effects: deve essere ${SIDE_EFFECTS.join("|")}`);
  if (tool?.input_schema?.type !== "object") errors.push(`${path}.input_schema: deve essere JSON Schema object`);
  if (tool?.output_schema && tool.output_schema.type !== "object") errors.push(`${path}.output_schema: deve essere JSON Schema object`);
  return errors;
}

export function validateManifest(manifest) {
  const errors = [];
  if (!manifest || typeof manifest !== "object") return ["manifest: atteso object"];
  if (!ID_RE.test(manifest.id || "")) errors.push("manifest.id: solo minuscole, cifre, - e _");
  if (!VERSION_RE.test(manifest.version || "")) errors.push("manifest.version: semver x.y.z richiesto");
  for (const f of ["name", "description", "category"]) if (!manifest[f]) errors.push(`manifest.${f}: obbligatorio`);
  if (!Array.isArray(manifest.permissions_required)) errors.push("manifest.permissions_required: array richiesto");
  for (const [i, ui] of (manifest.ui_contributions || []).entries()) {
    if (!UI_SLOTS.includes(ui.slot)) errors.push(`ui_contributions[${i}].slot: deve essere ${UI_SLOTS.join("|")}`);
    if (!ui.title) errors.push(`ui_contributions[${i}].title: obbligatorio`);
  }
  if (!Array.isArray(manifest.tools) || manifest.tools.length === 0) errors.push("manifest.tools: almeno un tool richiesto");
  (manifest.tools || []).forEach((t, i) => errors.push(...validateTool(t, `tools[${i}]`)));
  const names = (manifest.tools || []).map(t => t.name);
  if (new Set(names).size !== names.length) errors.push("manifest.tools: nomi duplicati");
  return errors;
}

export function validateWorkflow(def) {
  const errors = [];
  if (!ID_RE.test(def?.id || "")) errors.push("workflow.id: non valido");
  if (!def?.name) errors.push("workflow.name: obbligatorio");
  if (!Array.isArray(def?.steps) || def.steps.length === 0) errors.push("workflow.steps: almeno uno step");
  const ids = new Set();
  for (const [i, step] of (def?.steps || []).entries()) {
    if (!step.id || ids.has(step.id)) errors.push(`steps[${i}].id: mancante o duplicato`);
    ids.add(step.id);
    if (!["tool", "approval", "condition"].includes(step.type)) errors.push(`steps[${i}].type: tool|approval|condition`);
    if (step.type === "tool" && !step.tool) errors.push(`steps[${i}].tool: obbligatorio`);
    if (step.type === "condition" && !step.condition?.path) errors.push(`steps[${i}].condition.path: obbligatorio`);
  }
  for (const step of def?.steps || [])
    for (const target of [step.next, step.then, step.else])
      if (target && target !== "end" && !ids.has(target)) errors.push(`step ${step.id}: target sconosciuto ${target}`);
  return errors;
}
