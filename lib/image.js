'use strict';
/**
 * lib/image.js — Generación de imágenes con IA para el comando .img
 *
 * 1) Pollinations (GRATIS, sin clave): https://pollinations.ai
 *    Solo funciona: GET https://image.pollinations.ai/prompt/<texto>
 * 2) OpenAI (opcional, de pago): si config.openAiApiKey está presente
 *    se usa POST https://api.openai.com/v1/images/generations
 *    Consigue tu clave en https://platform.openai.com/api-keys
 *    y pégala en config.js (openAiApiKey) o en .env (OPENAI_API_KEY=...)
 */
const config = require('../config');

async function generarConPollinations(prompt) {
  const w = config.pollinationsWidth || 512;
  const h = config.pollinationsHeight || 512;
  const url =
    'https://image.pollinations.ai/prompt/' +
    encodeURIComponent(prompt) +
    `?width=${w}&height=${h}&nologo=true&seed=${Date.now()}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'WhatsAppBot/1.0' },
    signal: AbortSignal.timeout(90000),
  });
  if (!res.ok) throw new Error('Pollinations respondió ' + res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf || buf.length < 1000) throw new Error('Pollinations devolvió una imagen vacía');
  return buf;
}

async function generarConOpenAI(prompt) {
  const key = config.openAiApiKey;
  if (!key) throw new Error('Sin clave de OpenAI configurada');
  const res = await fetch('https://api.openai.com/v1/images/generations', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + key,
    },
    body: JSON.stringify({
      model: config.openAiImageModel || 'gpt-image-1',
      prompt: prompt,
      n: 1,
      size: config.openAiImageSize || '1024x1024',
    }),
    signal: AbortSignal.timeout(120000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (data.error && data.error.message) || ('HTTP ' + res.status);
    throw new Error('OpenAI: ' + msg);
  }
  const item = data.data && data.data[0];
  if (!item) throw new Error('OpenAI no devolvió ninguna imagen');
  if (item.b64_json) return Buffer.from(item.b64_json, 'base64');
  if (item.url) {
    const r = await fetch(item.url, { signal: AbortSignal.timeout(60000) });
    if (!r.ok) throw new Error('No se pudo descargar la imagen de OpenAI');
    return Buffer.from(await r.arrayBuffer());
  }
  throw new Error('OpenAI devolvió un formato inesperado');
}

/**
 * Genera una imagen según el proveedor configurado.
 * Si el proveedor elegido falla, intenta el otro (si hay clave).
 * Devuelve un Buffer PNG/JPEG.
 */
async function generarImagen(prompt) {
  const provider = (config.imageProvider || 'pollinations').toLowerCase();
  const errores = [];

  if (provider === 'openai' && config.openAiApiKey) {
    try {
      return await generarConOpenAI(prompt);
    } catch (e) {
      errores.push(e.message);
      console.error('⚠️  OpenAI falló, probando Pollinations:', e.message);
    }
  }

  try {
    return await generarConPollinations(prompt);
  } catch (e) {
    errores.push(e.message);
    if (config.openAiApiKey && provider !== 'openai') {
      console.error('⚠️  Pollinations falló, probando OpenAI:', e.message);
      return await generarConOpenAI(prompt);
    }
    throw new Error(errores.join(' | '));
  }
}

module.exports = { generarImagen };
