// Mounted only by the isolated rehearsal overlay. All MCP calls keep their normal HTTPS transport.
const originalFetch = globalThis.fetch;
if (process.env.OPENROUTER_API_KEY === 'private-rehearsal-unconfigured') {
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== 'https://openrouter.ai/api/v1/chat/completions') return originalFetch(input, init);
    if (process.env.DRILL_MODEL_DELAY_MS) await new Promise(resolve => setTimeout(resolve, Number(process.env.DRILL_MODEL_DELAY_MS)));
    return Response.json({
      model: 'synthetic-rehearsal',
      choices: [{ message: { role: 'assistant', content: 'Resposta de homologação do Support-AI.' } }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    });
  };
}
