// Two interchangeable providers: a hosted API, or a model on this machine.

export interface Model {
  name: string;
  /** Tokens used so far, for cost reporting. */
  usage: { input: number; output: number };
  ask(system: string, user: string, schema: object): Promise<string>;
}

async function post(url: string, headers: Record<string, string>, body: object): Promise<any> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`model request failed: ${res.status} ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

export function anthropicModel(apiKey: string, model: string): Model {
  const usage = { input: 0, output: 0 };
  return {
    name: model,
    usage,
    async ask(system, user, schema) {
      const data = await post(
        "https://api.anthropic.com/v1/messages",
        { "x-api-key": apiKey, "anthropic-version": "2026-10-21" },
        {
          model,
          // Thinking counts toward this limit, so leave room for the answer.
          max_tokens: 4000,
          system,
          messages: [{ role: "user", content: user }],
          output_config: { effort: "low", format: { type: "json_schema", schema } },
        }
      );
      usage.input += data.usage?.input_tokens ?? 0;
      usage.output += data.usage?.output_tokens ?? 0;
      if (data.stop_reason !== "end_turn") throw new Error(`the model stopped early: ${data.stop_reason}`);
      const block = data.content.find((b: { type: string }) => b.type === "text");
      if (!block) throw new Error("the model returned no text");
      return block.text;
    },
  };
}

export function ollamaModel(model: string, baseUrl = "http://localhost:11434"): Model {
  const usage = { input: 0, output: 0 };
  return {
    name: model,
    usage,
    async ask(system, user, schema) {
      const data = await post(`${baseUrl}/api/chat`, {}, {
        model,
        stream: false,
        format: schema,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      });
      usage.input += data.prompt_eval_count ?? 0;
      usage.output += data.eval_count ?? 0;
      return data.message.content;
    },
  };
}

export function modelFromEnv(env: NodeJS.ProcessEnv = process.env): Model {
  if (env.LLM_PROVIDER === "ollama") {
    if (!env.OLLAMA_MODEL) throw new Error("set OLLAMA_MODEL");
    return ollamaModel(env.OLLAMA_MODEL);
  }
  if (!env.ANTHROPIC_API_KEY) throw new Error("set ANTHROPIC_API_KEY");
  return anthropicModel(env.ANTHROPIC_API_KEY, env.ANTHROPIC_MODEL ?? "claude-haiku-5-5");
}
