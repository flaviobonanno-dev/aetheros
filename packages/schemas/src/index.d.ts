export declare const SIDE_EFFECTS: readonly string[];
export declare const UI_SLOTS: readonly string[];
export declare function validateAgainstSchema(schema: object, value: unknown, path?: string): string[];
export declare function validateTool(tool: object, path?: string): string[];
export declare function validateManifest(manifest: object): string[];
export declare function validateWorkflow(def: object): string[];
