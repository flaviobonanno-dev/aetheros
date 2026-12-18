// SDK per creare app custom AetherOS: helper dichiarativi + tipi (index.d.ts).
export function defineTool(tool) {
  return { side_effects: "read", requires_approval: false, idempotency_key_required: false,
           input_schema: { type: "object", properties: {} },
           output_schema: { type: "object", properties: {} }, ...tool };
}
export function defineApp(manifest) {
  return { icon: "◆", category: "custom", permissions_required: [],
           ui_contributions: [], workflow_hooks: [], ...manifest,
           tools: (manifest.tools || []).map(defineTool) };
}
export function defineWorkflow(def) { return { version: "1.0.0", steps: [], ...def }; }
export const bundle = (manifest, handlerCode) => ({ manifest: defineApp(manifest), handler_code: handlerCode });
