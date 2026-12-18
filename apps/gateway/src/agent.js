// Agent console: provider OpenAI-compatibile (Ollama/OpenRouter/Groq/Gemini…)
// con tool del broker in function-calling; senza provider, demo deterministica.
export async function agentChat(broker, { message, provider, actor, role }) {
  if (!provider?.base_url || !provider?.model) return demoChat(broker, message, actor, role);
  const tools = broker.searchTools().map(t => ({
    type: "function",
    function: { name: t.name.replaceAll(".", "__"), description: t.description, parameters: t.input_schema },
  }));
  const messages = [
    { role: "system", content: "Sei l'agente di AetherOS. Usa i tool per ispezionare e governare il sistema. Rispetta approvazioni e dry-run." },
    { role: "user", content: message },
  ];
  const toolEvents = [];
  for (let round = 0; round < 6; round++) {
    const res = await fetch(provider.base_url.replace(/\/$/, "") + "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json",
                 ...(provider.api_key ? { Authorization: `Bearer ${provider.api_key}` } : {}) },
      body: JSON.stringify({ model: provider.model, messages, tools }),
    });
    if (!res.ok) throw new Error(`Provider HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data = await res.json();
    const reply = data.choices?.[0]?.message;
    if (!reply) throw new Error("Risposta provider inattesa");
    if (!reply.tool_calls?.length) return { reply: reply.content || "", tool_events: toolEvents, mode: "provider" };
    messages.push(reply);
    for (const call of reply.tool_calls) {
      const name = call.function.name.replaceAll("__", ".");
      let result;
      try {
        result = await broker.invoke(name, JSON.parse(call.function.arguments || "{}"),
          { actor, actor_type: "agent", role, idempotency_key: call.id });
      } catch (e) { result = { status: "error", data: { error: e.message } }; }
      toolEvents.push({ tool: name, result });
      messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
    }
  }
  throw new Error("Troppi giri di tool-call");
}

// Demo offline: comandi strutturati per testare il vertical slice senza LLM.
//   tool <nome> {json}   |   apps   |   tools [query]
export async function demoChat(broker, message, actor, role) {
  const text = message.trim();
  if (text === "apps") {
    const r = await broker.invoke("registry.list_apps", {}, { actor, actor_type: "agent", role });
    return { reply: `App installate: ${r.data.apps.map(a => `${a.manifest.id} (${a.status})`).join(", ") || "nessuna"}`,
             tool_events: [{ tool: "registry.list_apps", result: r }], mode: "demo" };
  }
  if (text.startsWith("tools")) {
    const r = await broker.invoke("tools.search", { query: text.slice(5).trim() }, { actor, actor_type: "agent", role });
    return { reply: `Tool attivi: ${r.data.tools.map(t => t.name).join(", ")}`,
             tool_events: [{ tool: "tools.search", result: r }], mode: "demo" };
  }
  const match = text.match(/^tool\s+([\w.-]+)\s*(\{.*\})?$/s);
  if (match) {
    const input = match[2] ? JSON.parse(match[2]) : {};
    const { idempotency_key, ...cleanInput } = input;
    const r = await broker.invoke(match[1], cleanInput,
      { actor, actor_type: "agent", role, idempotency_key: idempotency_key || undefined });
    return { reply: JSON.stringify(r.data, null, 2), tool_events: [{ tool: match[1], result: r }], mode: "demo" };
  }
  return { reply: "Modalità demo (nessun provider configurato). Comandi: `apps`, `tools [query]`, `tool <nome> {json}`. " +
                  "Configura un provider gratuito (Ollama/OpenRouter/Groq/Gemini) in Admin per la chat LLM vera.",
           tool_events: [], mode: "demo" };
}
