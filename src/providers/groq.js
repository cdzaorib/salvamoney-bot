'use strict';

// O polyfill precisa vir antes de axios/groq-sdk: no Node 24 o undici usa File ao carregar.
const { File } = require('node:buffer');

if (!globalThis.File) {
  globalThis.File = File;
}

const axios = require('axios');
const Groq = require('groq-sdk');
const { messagesToOpenAi, responseFromOpenAi, toolsToOpenAi } = require('../ai/providers/openai-format');

// Estes modelos "pensam" antes de responder, o que gasta tempo e dinheiro. Aqui basta a resposta.
function thinkingOptions(model) {
  const name = String(model || '');

  if (name.startsWith('qwen/')) return { reasoning_effort: 'none' };

  return name.startsWith('openai/gpt-oss') ? { reasoning_effort: 'low' } : {};
}

function createGroqClient(config) {
  const client = config.groqApiKey
    ? new Groq({
      apiKey: config.groqApiKey,
      maxRetries: Number.isInteger(config.groqMaxRetries) ? config.groqMaxRetries : 1,
    })
    : null;

  function limparBase64(v = '') {
    return String(v).replace(/^data:.*?;base64,/, '').trim();
  }

  async function baixarMediaComoBase64(mediaUrl) {
    if (!mediaUrl) return null;

    const r = await axios.get(mediaUrl, {
      responseType: 'arraybuffer',
      timeout: config.mediaDownloadTimeoutMs || 60000,
      maxContentLength: Infinity,
      maxBodyLength: Infinity,
    });

    return Buffer.from(r.data).toString('base64');
  }

  async function chamarIA(mensagens) {
    if (!config.groqApiKey) {
      throw new Error('GROQ_API_KEY ausente.');
    }

    const r = await client.chat.completions.create(
      {
        model: config.groqModel,
        messages: mensagens,
        temperature: 0.2,
        max_tokens: 500,
        ...thinkingOptions(config.groqModel),
      },
      {
        maxRetries: 0,
        timeout: config.aiLegacyTimeoutMs || 30000,
      }
    );

    return r.choices?.[0]?.message?.content?.trim() || '';
  }

  // verbose_json devolve a duração, usada para o custo real do Whisper (cobrado por hora).
  async function transcreverAudioDetalhado(base64Audio, mimeType = 'audio/ogg') {
    if (!config.groqApiKey) {
      throw new Error('GROQ_API_KEY ausente.');
    }

    const buffer = Buffer.from(limparBase64(base64Audio), 'base64');

    if (buffer.length > 24 * 1024 * 1024) {
      throw new Error('Áudio maior que 24MB.');
    }

    const r = await client.audio.transcriptions.create(
      {
        file: await Groq.toFile(buffer, 'audio.ogg', {
          type: mimeType || 'audio/ogg',
        }),
        model: config.groqAudioModel,
        language: 'pt',
        response_format: 'verbose_json',
      },
      {
        timeout: config.groqAudioTimeoutMs || 60000,
      }
    );
    const durationSeconds = Number(r.duration);

    return {
      durationSeconds: Number.isFinite(durationSeconds) ? durationSeconds : null,
      text: r.text?.trim() || '',
    };
  }

  async function transcreverAudio(base64Audio, mimeType = 'audio/ogg') {
    return (await transcreverAudioDetalhado(base64Audio, mimeType)).text;
  }

  async function analisarImagem(base64Image, mimeType = 'image/jpeg', today = new Date().toISOString().slice(0, 10)) {
    if (!config.groqApiKey) {
      throw new Error('GROQ_API_KEY ausente.');
    }

    const imageUrl = `data:${mimeType || 'image/jpeg'};base64,${limparBase64(base64Image)}`;

    const r = await client.chat.completions.create(
      {
        model: config.groqVisionModel,
        messages: [
          {
            role: 'system',
            content: `Você é o leitor de comprovantes do SalvaMoney.

Extraia dados financeiros de imagens, prints, notas fiscais e comprovantes.

Responda APENAS JSON válido, sem markdown.

Formato quando encontrar gasto:
{"encontrou_gasto":true,"desc":"descrição curta","valor":00.00,"cat":"Categoria","data":"YYYY-MM-DD"}

Categorias permitidas:
Alimentação, Moradia, Transporte, Saúde, Lazer, Educação, Roupas, Academia, Outros.

Regras de categoria:
- mercado, supermercado, restaurante, almoço, jantar, lanche, ifood, padaria, pizza, comida → Alimentação
- uber, 99, gasolina, posto, ônibus, estacionamento → Transporte
- farmácia, remédio, consulta, médico, exame → Saúde
- aluguel, luz, água, internet, condomínio, gás → Moradia
- netflix, spotify, cinema, bar, festa, ingresso → Lazer
- academia, gym, musculação, pilates → Academia

Regras da data:
- Use o dia da compra ou do pagamento que aparece na imagem. Hoje é ${today}.
- Sem data na imagem, responda "data":null.

No pagamento da fatura de um cartão, escreva em desc "fatura" e o nome do cartão.

Dinheiro recebido, depósito, dinheiro guardado e transferência entre contas da mesma pessoa não são gasto.

Se não encontrar gasto claro:
{"encontrou_gasto":false}

Nunca invente valor.`,
          },
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: 'Analise esta imagem e extraia o gasto principal. Não invente valor.',
              },
              {
                type: 'image_url',
                image_url: {
                  url: imageUrl,
                },
              },
            ],
          },
        ],
        temperature: 0.1,
        max_tokens: 400,
        ...thinkingOptions(config.groqVisionModel),
      },
      {
        timeout: config.groqVisionTimeoutMs || 60000,
      }
    );

    return r.choices?.[0]?.message?.content?.trim() || '';
  }

  // Texto: Qwen para conversar, GPT-OSS como reserva. A repetição fica a cargo do gateway de IA.
  // `tools` são as ferramentas que o modelo pode chamar; as chamadas pedidas voltam em `toolCalls`.
  async function chatCompletion({
    json = false,
    maxTokens = 600,
    messages,
    model = config.groqFallbackModel,
    temperature = 0.2,
    timeoutMs = config.groqFallbackTimeoutMs || 2500,
    tools = [],
  }) {
    if (!config.groqApiKey) {
      throw new Error('not_configured');
    }

    const r = await client.chat.completions.create(
      {
        model,
        messages: messagesToOpenAi(messages),
        temperature,
        max_tokens: maxTokens,
        ...(tools.length ? { tool_choice: 'auto', tools: toolsToOpenAi(tools) } : {}),
        ...(json && !tools.length ? { response_format: { type: 'json_object' } } : {}),
        ...thinkingOptions(model),
      },
      {
        maxRetries: 0,
        timeout: timeoutMs,
      }
    );

    return responseFromOpenAi(r);
  }

  return {
    analisarImagem,
    baixarMediaComoBase64,
    chamarIA,
    chatCompletion,
    transcreverAudio,
    transcreverAudioDetalhado,
  };
}

module.exports = {
  createGroqClient,
};
