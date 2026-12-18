// Auth API key + RBAC. Seed dev SOLO locale; in produzione OIDC/JWT + mTLS agenti.
export const DEV_KEYS = {
  "aether-admin-dev": { actor: "flavio", role: "admin" },
  "aether-operator-dev": { actor: "operator", role: "operator" },
  "aether-agent-dev": { actor: "agent", role: "agent" },
  "aether-viewer-dev": { actor: "viewer", role: "viewer" },
};
export function authenticate(req) {
  const key = req.headers["x-api-key"];
  const envKeys = process.env.AETHER_API_KEYS ? JSON.parse(process.env.AETHER_API_KEYS) : DEV_KEYS;
  return (key && envKeys[key]) || null;
}
// Matrice permessi per side_effects
const MATRIX = {
  admin: ["read", "write", "external", "destructive"],
  operator: ["read", "write", "external"],
  agent: ["read", "write"],
  viewer: ["read"],
};
export const canInvoke = (role, sideEffects) => (MATRIX[role] || []).includes(sideEffects);
export const canApprove = role => ["admin", "operator"].includes(role);
export const canManageApps = role => ["admin", "operator"].includes(role);
