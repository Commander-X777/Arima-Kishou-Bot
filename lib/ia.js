'use strict';
/**
 * lib/ia.js — Chat con IA gratuito vía Pollinations (sin clave).
 * Si hay clave de OpenAI en config, se usa OpenAI en su lugar.
 * https://pollinations.ai
 */
const config = require('../config');

async function responderIA(pregunta) {
  if (config.openAiApiKey) {
    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.openAiApiKey },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          messages: [
            { role: 'system', content: `Eres ${config.botName || 'Arima Kishou'}, un bot de WhatsApp en español, útil y amable. Responde breve y claro. Tu creador es ${config.ownerName || 'Joji Fan x Friends'}.` },
            { role: 'user', content: pregunta },
          ],
        }),
        signal: AbortSignal.timeout(60000),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.choices && data.choices[0]) return data.choices[0].message.content.trim();
      throw new Error((data.error && data.error.message) || 'OpenAI HTTP ' + res.status);
    } catch (e) {
      console.error('⚠️ OpenAI IA falló, usando Pollinations:', e.message);
    }
  }

  const prompt = `Eres ${config.botName || 'Arima Kishou'}, un bot de WhatsApp en español, útil y amable. Tu creador es ${config.ownerName || 'Joji Fan x Friends'}. Responde breve y claro a esto: ${pregunta}`;
  const url = 'https://text.pollinations.ai/' + encodeURIComponent(prompt) + '?model=openai';
  const res = await fetch(url, {
    headers: { 'User-Agent': 'ArimaKishouBot/1.0' },
    signal: AbortSignal.timeout(90000),
  });
  if (!res.ok) throw new Error('Pollinations IA respondió ' + res.status);
  const texto = (await res.text()).trim();
  if (!texto) throw new Error('La IA no devolvió respuesta');
  return texto;
}

module.exports = { responderIA };
