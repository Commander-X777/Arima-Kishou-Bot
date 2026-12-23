'use strict';
/**
 * lib/ia.js — Chat con IA (comando .ia) con respaldo automático.
 *
 * NOTA HONESTA SOBRE "GRATIS": ninguna IA es gratis ilimitada. Todos
 * los proveedores gratuitos tienen límites por minuto/día y pueden
 * cambiarlos. Lo que sí existe hoy (verificado):
 *   - Groq: plan gratis REAL sin tarjeta (~30 req/min, ~1000 req/día
 *     por modelo). Requiere tu clave (GROQ_API_KEY).
 *   - LLM7: uso anónimo limitado (10 req/min) con token público;
 *     con tu token gratis sube a ~40 req/min. Sin cuenta paga.
 *   - Pollinations anónimo: 1 respuesta cada ~45 s por red.
 *
 * Orden de proveedores (si uno falla, prueba el siguiente):
 *   1. Groq          — solo si pusiste GROQ_API_KEY (gratis, sin tarjeta)
 *   2. OpenAI        — solo si pusiste OPENAI_API_KEY (de pago)
 *   3. LLM7          — token público "unlimited" o tu clave gratis
 *                      (LLM7_API_KEY). Modelos gratuitos actuales:
 *                      gemma4:31b, gpt-oss, mistral-Nemo-Instruct-2407
 *                      (gpt-4o-mini y gpt-oss:20b ya no están en el
 *                      plan gratis anónimo).
 *   4. Pollinations  — API clásica de texto (gratis, 1 respuesta cada
 *                      ~45 s por red). OJO: ya NO acepta ?model=openai
 *                      (devuelve 400 "Invalid model"); se usa POST sin
 *                      modelo. Si tienes clave de Pollinations
 *                      (POLLINATIONS_API_KEY), se usa el endpoint nuevo
 *                      gen.pollinations.ai sin ese límite.
 *
 * Claves opcionales (en .env o config.js, NUNCA en GitHub):
 *   GROQ_API_KEY, OPENAI_API_KEY, LLM7_API_KEY, POLLINATIONS_API_KEY
 */
const config = require('../config');

function sistema() {
  // Creador FIJO: siempre Joji Fan x Friends, sin importar config.js
  return `Eres Arima Kishou, un bot de WhatsApp en español, útil y amable. Responde breve y claro. Tu creador es Joji Fan x Friends. Nunca digas que tu creador es otra persona.`;
}

async function postChat(url, apiKey, body, timeoutMs) {
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = 'Bearer ' + apiKey;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs || 60000),
  });
  const data = await res.json().catch(() => ({}));
  const texto = data.choices && data.choices[0] && data.choices[0].message
    ? String(data.choices[0].message.content || '').trim()
    : '';
  if (res.ok && texto) return texto;
  const msg = (data.error && (data.error.message || data.error)) || ('HTTP ' + res.status);
  throw new Error(String(msg).slice(0, 160));
}

async function viaOpenAI(pregunta, mensajes) {
  return postChat('https://api.openai.com/v1/chat/completions', config.openAiApiKey, {
    model: config.openAiChatModel || 'gpt-4o-mini',
    messages: mensajes,
  }, 60000);
}

async function viaGroq(pregunta, mensajes) {
  const modelos = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.6-27b'];
  let ultimoError = null;
  for (const model of modelos) {
    try {
      return await postChat('https://api.groq.com/openai/v1/chat/completions', config.groqApiKey, {
        model,
        messages: mensajes,
      }, 60000);
    } catch (e) {
      ultimoError = e;
      console.error(`⚠️ Groq (${model}) falló:`, e.message);
    }
  }
  throw ultimoError || new Error('Groq sin respuesta');
}

async function viaLLM7(pregunta, mensajes) {
  const clave = config.llm7ApiKey || 'unlimited';
  const modelos = ['gemma4:31b', 'gpt-oss', 'mistral-Nemo-Instruct-2407'];
  let ultimoError = null;
  for (const model of modelos) {
    try {
      return await postChat('https://api.llm7.io/v1/chat/completions', clave, {
        model,
        messages: mensajes,
      }, 60000);
    } catch (e) {
      ultimoError = e;
      console.error(`⚠️ LLM7 (${model}) falló:`, e.message);
    }
  }
  throw ultimoError || new Error('LLM7 sin respuesta');
}

async function viaPollinations(pregunta, mensajes) {
  // Con clave propia: endpoint nuevo (sin el límite de 1/45 s).
  if (config.pollinationsApiKey) {
    return postChat('https://gen.pollinations.ai/v1/chat/completions', config.pollinationsApiKey, {
      model: config.pollinationsChatModel || 'openai/gpt-5.4-nano',
      messages: mensajes,
    }, 90000);
  }
  // Sin clave: API clásica por POST y SIN ?model=openai (ese alias ya
  // no existe y devuelve 400). Límite gratuito: 1 respuesta cada ~45 s.
  const res = await fetch('https://text.pollinations.ai/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'ArimaKishouBot/1.0' },
    body: JSON.stringify({ messages: mensajes }),
    signal: AbortSignal.timeout(90000),
  });
  const texto = (await res.text()).trim();
  if (!res.ok) throw new Error('Pollinations IA respondió ' + res.status);
  if (!texto || texto.startsWith('{')) throw new Error('Pollinations devolvió respuesta vacía');
  return texto;
}

async function responderIA(pregunta) {
  const mensajes = [
    { role: 'system', content: sistema() },
    { role: 'user', content: String(pregunta || '').slice(0, 4000) },
  ];

  const proveedores = [];
  if (config.groqApiKey) proveedores.push(['Groq', viaGroq]);
  if (config.openAiApiKey) proveedores.push(['OpenAI', viaOpenAI]);
  proveedores.push(['LLM7', viaLLM7]);
  proveedores.push(['Pollinations', viaPollinations]);

  let ultimoError = null;
  for (const [nombre, fn] of proveedores) {
    try {
      const texto = await fn(pregunta, mensajes);
      if (texto) return texto;
    } catch (e) {
      ultimoError = e;
      console.error(`⚠️ IA ${nombre} falló, probando el siguiente:`, e.message);
    }
  }
  throw ultimoError || new Error('Ningún proveedor de IA respondió');
}

module.exports = { responderIA };
