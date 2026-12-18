export interface ToolDef { name: string; description: string; input_schema: object; output_schema?: object;
  side_effects: "read"|"write"|"external"|"destructive"; requires_approval?: boolean; idempotency_key_required?: boolean; }
export interface AppManifest { id: string; version: string; name: string; description: string; category: string;
  icon?: string; permissions_required: string[]; ui_contributions?: object[]; tools: ToolDef[]; workflow_hooks?: object[]; }
export declare function defineTool(tool: ToolDef): ToolDef;
export declare function defineApp(manifest: AppManifest): AppManifest;
export declare function defineWorkflow(def: object): object;
export declare function bundle(manifest: AppManifest, handlerCode: string): object;
