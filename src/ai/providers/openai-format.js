'use strict';

// O formato de conversa que o bot usa por dentro, igual para todos os provedores, e a tradução
// dele para a API de "chat completions" (OpenAI, Groq, DeepSeek, Gemini e Ollama em /v1).
//
// Mensagem interna:
//   { role: 'system' | 'user', content }
//   { role: 'assistant', content, toolCalls: [{ id, name, args }], raw }
//   { role: 'tool', toolCallId, name, content, isError }
// Ferramenta interna: { name, description, parameters } com `parameters` em JSON Schema.
// Resposta interna: { text, toolCalls, stopReason, usage: { inputTokens, outputTokens }, raw }
//   stopReason: 'end' | 'tool_calls' | 'length' | 'refusal' | 'other'

function toolsToOpenAi(tools = []) {
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters || { type: 'object', properties: {} },
    },
  }));
}

function messagesToOpenAi(messages = []) {
  return messages.map((message) => {
    if (message.role === 'tool') {
      return {
        role: 'tool',
        tool_call_id: message.toolCallId,
        content: String(message.content ?? ''),
      };
    }

    if (message.role === 'assistant' && message.toolCalls?.length) {
      return {
        role: 'assistant',
        content: message.content ? String(message.content) : null,
        tool_calls: message.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: JSON.stringify(call.args || {}) },
        })),
      };
    }

    return { role: message.role, content: String(message.content ?? '') };
  });
}

// Os argumentos chegam como texto JSON (ou já como objeto, no Ollama). O que não for um objeto
// válido fica marcado: a ferramenta não roda e o modelo recebe o erro para tentar de novo.
function parseArguments(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return { args: raw, invalid: false };
  }

  const text = String(raw ?? '').trim();

  if (!text) {
    return { args: {}, invalid: false };
  }

  try {
    const parsed = JSON.parse(text);

    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? { args: parsed, invalid: false }
      : { args: {}, invalid: true };
  } catch (_) {
    return { args: {}, invalid: true };
  }
}

function toolCallsFromOpenAi(list) {
  return (Array.isArray(list) ? list : [])
    .filter((call) => call?.function?.name)
    .map((call, index) => {
      const { args, invalid } = parseArguments(call.function.arguments);

      return {
        args,
        // Alguns provedores devolvem a chamada sem identificador.
        id: String(call.id || `call_${index + 1}`),
        ...(invalid ? { invalid: true } : {}),
        name: String(call.function.name),
      };
    });
}

function stopReasonFromOpenAi(finishReason, toolCalls) {
  if (finishReason === 'length') return 'length';
  if (finishReason === 'content_filter') return 'refusal';
  if (toolCalls.length) return 'tool_calls';

  return ['stop', 'tool_calls', 'function_call', null, undefined].includes(finishReason) ? 'end' : 'other';
}

function responseFromOpenAi(data = {}) {
  const choice = data.choices?.[0] || {};
  const message = choice.message || {};
  const stopped = choice.finish_reason;
  // Resposta cortada pelo limite pode trazer uma chamada pela metade: nenhuma é aproveitada.
  const toolCalls = stopped === 'length' ? [] : toolCallsFromOpenAi(message.tool_calls);

  return {
    stopReason: stopReasonFromOpenAi(stopped, toolCalls),
    text: typeof message.content === 'string' ? message.content.trim() : '',
    toolCalls,
    usage: {
      inputTokens: Number(data.usage?.prompt_tokens || 0),
      outputTokens: Number(data.usage?.completion_tokens || 0),
    },
  };
}

module.exports = {
  messagesToOpenAi,
  parseArguments,
  responseFromOpenAi,
  toolCallsFromOpenAi,
  toolsToOpenAi,
};
