'use strict';
/**
 * ============================================================
 *  config.js — PERSONALIZACIÓN DEL BOT
 *  Cambia aquí TODO lo que quieras: nombre, dueño, prefijo,
 *  imágenes, temática, claves de IA, etc.
 *  Después de guardar, reinicia el bot (Ctrl+C y npm start).
 * ============================================================
 */

require('dotenv').config();

// Limpia claves pegadas en .env con espacios o comillas accidentales,
// para que la IA no falle por un error de tipeo al copiar la clave.
function claveLimpia(valor) {
  if (!valor) return '';
  return String(valor).trim().replace(/^["']|["']$/g, '').trim();
}

module.exports = {
  // ---------- IDENTIDAD DEL BOT ----------
  // NOTA: botName, creatorCredit, presentationText y ownerName se
  // fuerzan en index.js a Arima Kishou / Joji Fan x Friends. Aunque
  // edites estos valores, el bot siempre mostrará al creador fijo.
  botName: 'Arima Kishou',
  botTheme: 'El mejor bot de gestión del mundo y gratis', // personaje / temática (aparece en el menú)
  creatorCredit: 'By Joji Fan x Friends',
  presentationText: 'Soy Arima Kishou, el mejor bot de gestión del mundo y gratis',
  ownerName: 'Joji Fan x Friends',
  // Número del dueño SOLO dígitos, con código de país. Ej: 521234567890 (México)
  // Déjalo vacío '' si aún no lo sabes; puedes ponerlo después y reiniciar.
  ownerNumber: '',

  // ---------- PREFIJO ----------
  // Multiprefijos: el bot responde a CUALQUIERA de estos prefijos.
  // Ejemplos que funcionan igual: .menu  /menu  !menu  #menu  $menu
  // El primero de la lista es el "principal" (el que se muestra en el menú).
  prefixes: ['.', '/', '!', '#', '$', '%', '&', '*', '-', '+'],
  prefix: '.', // compatibilidad: prefijo principal (debe coincidir con prefixes[0])

  // ---------- IMÁGENES ----------
  // Puedes poner: una ruta local ('./assets/menu.jpg') o una URL ('https://...')
  // Si el archivo no existe, el bot enviará el texto sin imagen (sin romperse).
  menuImage: './assets/menu.jpg',
  welcomeImage: './assets/menu.jpg',
  // Vídeo que el bot envía al entrar a un grupo donde es admin:
  welcomeVideo: './assets/bienvenida.mp4',

  // ---------- SESIÓN Y BASE DE DATOS ----------
  sessionFolder: './session',
  databaseFile: './data/db.json',

  // ---------- CRÉDITOS ----------
  startingCredits: 100,        // créditos con los que empieza cada usuario nuevo
  creditsPerMessage: 2,        // créditos que ganas por escribir en el grupo
  creditEarnCooldownSec: 60,   // espera entre ganancias por mensajes (anti-farming)
  dailyReward: 75,             // recompensa de .diario
  rouletteCooldownSec: 30,     // espera entre usos de .ruleta
  rouletteDefaultBet: 10,      // apuesta por defecto si escribes solo .ruleta
  rouletteMinBet: 5,
  rouletteMaxBet: 500,

  // ---------- ANTI-SPAM ----------
  antiSpamEnabled: true,
  spamWindowSec: 10,           // 5 mensajes en 10 segundos = spam
  spamRepeatWindowSec: 60,     // 5 mensajes repetidos en 60 segundos = spam
  spamThreshold: 5,
  spamMuteMinutes: 5,

  // ---------- FANTASMAS ----------
  // Se considera fantasma quien nunca escribió o no escribe desde hace X días.
  ghostInactiveDays: 7,

  // ---------- IMÁGENES CON IA (.img) ----------
  // OPCIÓN GRATUITA (recomendada, sin clave): Pollinations.
  // No necesitas registrarte ni pegar ninguna clave: ya viene activada.
  // Página: https://pollinations.ai
  //
  // OPCIÓN CON OPENAI (opcional, de pago): pega tu clave abajo o en .env
  // Consíguela en: https://platform.openai.com/api-keys
  // Pégala en:  openAiApiKey: 'sk-...'   o en el archivo .env (OPENAI_API_KEY=...)
  // Si hay clave de OpenAI se usará OpenAI; si no, se usa la opción gratuita.
  imageProvider: 'pollinations', // 'pollinations' (gratis) | 'openai'
  openAiApiKey: claveLimpia(process.env.OPENAI_API_KEY),
  openAiImageModel: 'gpt-image-1',
  openAiImageSize: '1024x1024',
  pollinationsWidth: 512,
  pollinationsHeight: 512,

  // ---------- CHAT CON IA (.ia) ----------
  // OJO, con honestidad: ninguna IA es gratis ilimitada. Todos los
  // planes gratis tienen límites por minuto/día. El bot prueba solo,
  // en orden: Groq (si hay clave) -> OpenAI (si hay clave) -> LLM7
  // -> Pollinations. Sin ninguna clave también responde, pero más
  // lento y con más límites.
  // IMPORTANTE: la clave solo va en tu Termux (.env). NUNCA la pegues
  // en chats ni la subas a GitHub.
  // - Groq GRATIS sin tarjeta (~1000 respuestas/día):
  //     https://console.groq.com/keys  ->  .env: GROQ_API_KEY=tu-clave
  // - LLM7 (token gratis, ~40 req/min): https://dash.llm7.io/#/api-keys
  //     ->  .env: LLM7_API_KEY=tu-token
  // - Pollinations gratis: https://enter.pollinations.ai/keys
  //     ->  .env: POLLINATIONS_API_KEY=tu-token
  groqApiKey: claveLimpia(process.env.GROQ_API_KEY),
  llm7ApiKey: claveLimpia(process.env.LLM7_API_KEY),
  pollinationsApiKey: claveLimpia(process.env.POLLINATIONS_API_KEY),
  openAiChatModel: 'gpt-4o-mini',
  pollinationsChatModel: 'openai/gpt-5.4-nano',

  // ---------- TIENDA (.tienda / .comprar) ----------
  // precio en créditos. duracionDias: 0 = para siempre / 1 uso según el item.
  shop: [
    { id: 1, nombre: 'Pase VIP', precio: 500, duracionDias: 30, tipo: 'vip', descripcion: 'Insignia VIP junto a tu nombre por 30 días.' },
    { id: 2, nombre: 'Pase Anti-Mute', precio: 800, duracionDias: 30, tipo: 'antimute', descripcion: 'Inmune a silencios (spam y manuales) por 30 días. El dueño sí puede mutearte.' },
    { id: 3, nombre: 'Apodo personalizado', precio: 200, duracionDias: 0, tipo: 'apodo', descripcion: 'Cambia cómo te muestra el bot. Uso: .comprar 3 <tu apodo>' },
    { id: 4, nombre: 'Título exclusivo', precio: 250, duracionDias: 0, tipo: 'titulo', descripcion: 'Un título especial junto a tu nombre. Uso: .comprar 4 <tu título>' },
    { id: 5, nombre: 'Escudo anti-kick', precio: 600, duracionDias: 0, tipo: 'escudo', descripcion: 'Bloquea 1 expulsión. Se consume al usarse. No aplica contra el dueño.' },
    { id: 6, nombre: 'Recompensa diaria x2', precio: 400, duracionDias: 7, tipo: 'doblediario', descripcion: 'Tu .diario da el doble durante 7 días.' },
    { id: 7, nombre: 'Marco de perfil dorado', precio: 350, duracionDias: 0, tipo: 'marco', descripcion: 'Insignia dorada permanente junto a tu nombre.' },
  ],
};
