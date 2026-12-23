'use strict';
/**
 * ============================================================
 *  MiBot — Bot completo de WhatsApp en español (Baileys v7)
 *  - Emparejamiento por código de 8 dígitos (sin QR)
 *  - Sesión guardada en ./session
 *  - Base de datos local en ./data/db.json
 *  - Créditos, ruleta, tienda, anti-spam, anti-links,
 *    fantasmas, actividad, stickers e imágenes con IA
 *  Arranca con:  npm start     (o: bash start.sh para auto-reinicio)
 * ============================================================
 */
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const pino = require('pino');
const {
  default: makeWASocket,
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  jidNormalizedUser,
  downloadContentFromMessage,
} = require('@whiskeysockets/baileys');

const config = require('./config');
const DB = require('./lib/db');
const { generarImagen } = require('./lib/image');
const { aSticker, extraerAudioSticker } = require('./lib/sticker');
const { buscarCancion, descargarCancion } = require('./lib/musica');
const Anime = require('./lib/anime');
const Descargas = require('./lib/descargas');
const Gacha = require('./lib/gacha');
const { responderIA } = require('./lib/ia');
const U = require('./lib/utils');

// ============================================================
//  CREADOR FIJO DEL BOT — NO SE PUEDE QUITAR NI CAMBIAR
//  Aunque alguien edite config.js o use comandos como
//  .setbotname, el crédito siempre será Joji Fan x Friends.
// ============================================================
const CREADOR_FIJO = 'Joji Fan x Friends';
const CREDITO_FIJO = 'By Joji Fan x Friends';
const BOT_FIJO = 'Arima Kishou';
const PRESENTACION_FIJA = 'Soy Arima Kishou, el mejor bot de gestión del mundo y gratis';
// Se fuerza el creador sin importar lo que diga config.js
config.ownerName = CREADOR_FIJO;
config.creatorCredit = CREDITO_FIJO;
config.botName = BOT_FIJO;
config.presentationText = PRESENTACION_FIJA;

// Multiprefijos: el bot responde a cualquiera de estos (config.prefixes)
const PREFIXES = (Array.isArray(config.prefixes) && config.prefixes.length
  ? config.prefixes
  : [config.prefix || '.']).filter((x) => typeof x === 'string' && x.length > 0);
const PREFIX = PREFIXES[0] || '.';
function detectarPrefijo(texto) {
  if (!texto) return null;
  const ordenados = [...PREFIXES].sort((a, b) => b.length - a.length);
  for (const pref of ordenados) {
    if (String(texto).startsWith(pref)) return pref;
  }
  return null;
}
const db = new DB(path.resolve(config.databaseFile));

// Memoria temporal (no se guarda en disco, se reconstruye sola)
const mem = {
  inicio: Date.now(),
  spam: {},          // clave -> [{ts, texto}]
  confirmaciones: {},// groupJid:sender -> { accion, target, expira }
  stickerPendiente: {}, // groupJid:sender -> { buffer, expira }
  gruposCache: {},   // groupJid -> { meta, ts } (evita pedir los datos a WhatsApp en cada mensaje)
  imagenesCache: {}, // ruta/url -> Buffer (el menú se envía al instante)
  mediaReciente: {}, // "remoteJid|id" y "|id" -> { media, tipo, expira } (rescate view-once)
};
const GRUPO_CACHE_MS = 5 * 60 * 1000; // 5 minutos
const MEDIA_RESCATE_MS = 30 * 60 * 1000; // 30 min para rescatar una cita view-once
const MEDIA_RESCATE_MAX = 300;

async function obtenerMetaGrupo(sock, groupJid, forzar = false) {
  const ahora = Date.now();
  const cache = mem.gruposCache[groupJid];
  if (!forzar && cache && (ahora - cache.ts) < GRUPO_CACHE_MS && cache.meta) {
    return cache.meta;
  }
  const meta = await sock.groupMetadata(groupJid).catch(() => (cache ? cache.meta : null));
  if (meta) mem.gruposCache[groupJid] = { meta, ts: ahora };
  return meta;
}

async function imagenCacheada(src) {
  if (!src) return null;
  if (mem.imagenesCache[src]) return mem.imagenesCache[src];
  const buf = await U.cargarImagen(src);
  if (buf) mem.imagenesCache[src] = buf;
  return buf;
}

// ---------------- Media de mensajes (foto/video/sticker) ----------------
// WhatsApp a veces envuelve la foto/video en mensajes efimeros o de una
// sola vista (ephemeralMessage / viewOnceMessage). Hay que desenrollarlos
// para que responder a una foto con .sticker siempre funcione.
function desenrollarMensaje(message) {
  let m = message || {};
  for (let i = 0; i < 6; i++) {
    const inner =
      m.ephemeralMessage?.message ||
      m.viewOnceMessage?.message ||
      m.viewOnceMessageV2?.message ||
      m.viewOnceMessageV2Extension?.message ||
      m.documentWithCaptionMessage?.message ||
      null;
    if (!inner) break;
    m = inner;
  }
  return m;
}

// Extrae el mensaje citado (respondido) ya desenrollado, o {} si no hay.
function mensajeCit(citado) {
  return desenrollarMensaje(citado || {});
}

// ---------------- Rescate de media view-once ----------------
// Al responder a una foto/video "ver una vez", WhatsApp a veces manda el
// mensaje citado solo con una vista previa (thumbnail), sin url ni
// mediaKey utilizables, y la descarga falla. Pero cuando esa foto LLEGO
// al bot, si traia sus datos completos. Por eso se guarda la media de
// cada mensaje entrante (solo los datos, sin descargar nada) y al hacer
// sticker de una cita sin datos se rescatan de aqui por id del mensaje.
function claveMediaReciente(remoteJid, id) {
  // remoteJid puede venir vacio: esa es la clave secundaria solo por id.
  return id ? (remoteJid || '') + '|' + id : '';
}

function guardarMediaReciente(msg) {
  try {
    const key = msg && msg.key ? msg.key : null;
    if (!key || !key.remoteJid || !key.id) return;
    const actual = desenrollarMensaje(msg.message);
    let media = null;
    let tipo = null;
    if (actual.imageMessage) { media = actual.imageMessage; tipo = 'image'; }
    else if (actual.videoMessage) { media = actual.videoMessage; tipo = 'video'; }
    else if (actual.stickerMessage) { media = actual.stickerMessage; tipo = 'sticker'; }
    else return;
    // Solo se guarda si trae datos reales de descarga.
    if (!media.mediaKey && !media.url && !media.directPath) return;
    const registro = { media, tipo, expira: Date.now() + MEDIA_RESCATE_MS };
    // Clave principal con el chat, y clave secundaria solo por id del
    // mensaje: asi el rescate tambien funciona si el JID del chat llega
    // en otro formato (LID vs numero) al momento de la cita.
    const clavesNuevas = [
      claveMediaReciente(key.remoteJid, key.id),
      claveMediaReciente('', key.id),
    ].filter(Boolean);
    for (const clave of clavesNuevas) {
      const claves = Object.keys(mem.mediaReciente);
      if (claves.length >= MEDIA_RESCATE_MAX) delete mem.mediaReciente[claves[0]];
      mem.mediaReciente[clave] = registro;
    }
  } catch (_) {}
}

function rescatarMediaReciente(remoteJid, stanzaId) {
  if (!stanzaId) return null;
  // Primero la clave completa (chat|id); si no esta, la secundaria (|id).
  const candidatos = [claveMediaReciente(remoteJid, stanzaId), claveMediaReciente('', stanzaId)].filter(Boolean);
  for (const clave of candidatos) {
    const guardada = mem.mediaReciente[clave];
    if (!guardada) continue;
    if (guardada.expira && guardada.expira < Date.now()) {
      delete mem.mediaReciente[clave];
      continue;
    }
    return guardada;
  }
  return null;
}

function mediaTieneDatos(media) {
  return !!(media && (media.mediaKey || media.url || media.directPath));
}

// Busca el media usable (imagen, video o sticker) en el mensaje actual
// o en el respondido. Devuelve { media, tipo, esCitada, stanzaId,
// participant } o null. stanzaId/participant identifican el mensaje
// citado original: hacen falta para pedir un enlace nuevo (reupload)
// cuando el enlace temporal del media ya caducó.
function buscarMediaMensaje(msg) {
  const actual = desenrollarMensaje(msg && msg.message);
  if (actual.imageMessage) return { media: actual.imageMessage, tipo: 'image', esCitada: false };
  if (actual.videoMessage) return { media: actual.videoMessage, tipo: 'video', esCitada: false };
  const ctx = actual.extendedTextMessage?.contextInfo;
  const citado = mensajeCit(ctx?.quotedMessage);
  const datosCita = {
    esCitada: true,
    stanzaId: ctx?.stanzaId || '',
    participant: ctx?.participant || ctx?.participantPn || '',
    remoteJidAlt: ctx?.remoteJidAlt || '',
  };
  const mediaCitada =
    citado.imageMessage ? { media: citado.imageMessage, tipo: 'image' } :
    citado.videoMessage ? { media: citado.videoMessage, tipo: 'video' } :
    citado.stickerMessage ? { media: citado.stickerMessage, tipo: 'sticker' } : null;
  if (mediaCitada) {
    if (mediaTieneDatos(mediaCitada.media)) {
      return { ...mediaCitada, ...datosCita };
    }
    // Vista previa view-once sin datos descargables: rescatar la media
    // completa guardada cuando el mensaje original llego al bot.
    const rescatada = rescatarMediaReciente(msg?.key?.remoteJid, datosCita.stanzaId);
    if (rescatada) {
      console.log('🛟 Media view-once rescatada de la caché para el mensaje', datosCita.stanzaId);
      return { media: rescatada.media, tipo: rescatada.tipo, ...datosCita, rescatada: true };
    }
    console.log('⚠️  La cita view-once llegó sin datos de descarga y no está en la caché (la foto llegó antes de encender el bot o ya expiró). stanzaId:', datosCita.stanzaId || '(sin id)');
    return { ...mediaCitada, ...datosCita, sinDatos: true };
  }
  // Respaldo: cualquier clave *Message con mimetype/url/mediaKey
  const origenes = [actual, citado];
  for (const org of origenes) {
    for (const k of Object.keys(org || {})) {
      const v = org[k];
      if (k.endsWith('Message') && v && (v.mimetype || v.url || v.mediaKey)) {
        const tipo = k.includes('video') ? 'video' : k.includes('sticker') ? 'sticker' : 'image';
        return { media: v, tipo, esCitada: org === citado, ...(org === citado ? datosCita : { esCitada: false }) };
      }
    }
  }
  // Ultimo recurso view-once: la cita no trajo media usable, pero quizas
  // la media completa quedo guardada cuando el mensaje llego al bot.
  const rescatadaFinal = rescatarMediaReciente(msg?.key?.remoteJid, datosCita.stanzaId);
  if (rescatadaFinal) {
    console.log('🛟 Media rescatada de la caché (sin media en la cita) para el mensaje', datosCita.stanzaId);
    return { media: rescatadaFinal.media, tipo: rescatadaFinal.tipo, ...datosCita, rescatada: true };
  }
  return null;
}

// Descarga el media (imagen/video/sticker) a Buffer.
// OJO: downloadContentFromMessage(media, tipo) usa el enlace temporal
// (mmg.whatsapp.net) tal cual viene en el mensaje y NO lo renueva. Si ese
// enlace ya caduco, WhatsApp responde 404/410 ("Failed to fetch stream")
// y el sticker muere aunque ffmpeg este bien instalado.
// sock.downloadMediaMessage SOLO renueva el enlace si recibe el cuarto
// argumento ctx = { reuploadRequest, logger } (verificado en Baileys
// messages.js: sin ctx, ante 404/410 simplemente relanza el error).
// Por eso aqui se reconstruye el mensaje completo (con el id real del
// mensaje que trae el media: stanzaId si es citado) y se descarga con
// sock + ctx, con reintentos por si el enlace falla al primer intento.
function construirMensajeMedia(media, tipo, msgOriginal, encontrado) {
  const claveTipo = tipo === 'video' ? 'videoMessage' : tipo === 'sticker' ? 'stickerMessage' : 'imageMessage';
  const mensaje = { [claveTipo]: media };
  const key = msgOriginal && msgOriginal.key ? { ...msgOriginal.key } : { remoteJid: '', id: '' };
  // reuploadRequest necesita el id REAL del mensaje que trae el media:
  // si el media venia citado, es el stanzaId de la cita (no el id del
  // mensaje .sticker), y en grupos tambien el participant original.
  if (encontrado && encontrado.esCitada) {
    if (encontrado.stanzaId) key.id = encontrado.stanzaId;
    if (encontrado.participant) key.participant = encontrado.participant;
    if (encontrado.remoteJidAlt) key.remoteJidAlt = encontrado.remoteJidAlt;
  }
  return { key, message: mensaje };
}

async function descargarMediaMensaje(media, tipo, sock, msgOriginal, encontrado) {
  let ultimoError = null;
  let mediaActual = media;
  // Intento 1: descarga normal con el enlace que trae el mensaje.
  // Intento 2: renovacion real con sock.updateMediaMessage (le pide al
  // aparato original que vuelva a subir la media y devuelve directPath
  // fresco). Esto corrige "Failed to fetch stream" (404/410) y tambien
  // "Media MAC mismatch", que ocurre cuando la URL regenerada desde un
  // directPath viejo apunta a otro contenido que no usa la mediaKey.
  for (let intento = 1; intento <= 2; intento++) {
    try {
      if (sock && typeof sock.downloadMediaMessage === 'function' && msgOriginal) {
        let mensajeCompleto = construirMensajeMedia(media, tipo, msgOriginal, encontrado);
        if (intento === 2) {
          if (typeof sock.updateMediaMessage !== 'function') {
            throw new Error('Este Baileys no trae updateMediaMessage para renovar el enlace');
          }
          console.log('🔄 Renovando media con updateMediaMessage para el mensaje', mensajeCompleto.key?.id || '(sin id)');
          // updateMediaMessage espera la respuesta del aparato original;
          // si no responde, puede quedarse colgado. Se limita a 20 s y,
          // si falla, se sigue con la media original.
          try {
            mensajeCompleto = await Promise.race([
              sock.updateMediaMessage(mensajeCompleto),
              new Promise((_, reject) => setTimeout(() => reject(new Error('La renovación de la media tardó demasiado (20 s)')), 20000)),
            ]);
          } catch (eRenov) {
            console.error('⚠️  No se pudo renovar la media, sigo con el enlace original:', eRenov.message);
          }
          const claveTipo2 = tipo === 'video' ? 'videoMessage' : tipo === 'sticker' ? 'stickerMessage' : 'imageMessage';
          mediaActual = mensajeCompleto?.message?.[claveTipo2] || media;
        }
        const ctxDescarga = {
          reuploadRequest: async (msg) => {
            // Renovacion real: Baileys pide al aparato original que
            // vuelva a subir la media y devuelve un directPath fresco
            // que si corresponde a esta mediaKey.
            console.log('🔄 Enlace caducado: renovando con updateMediaMessage para el mensaje', msg?.key?.id || '(sin id)');
            return Promise.race([
              sock.updateMediaMessage(msg),
              new Promise((_, reject) => setTimeout(() => reject(new Error('La renovación de la media tardó demasiado (20 s)')), 20000)),
            ]);
          },
          logger: pino({ level: 'silent' }),
        };
        const buf = await sock.downloadMediaMessage(mensajeCompleto, 'buffer', {}, ctxDescarga);
        if (buf && buf.length) return buf;
        throw new Error('La descarga desde WhatsApp llegó vacía');
      }
      const stream = await downloadContentFromMessage(media, tipo);
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      const buf = Buffer.concat(chunks);
      if (buf.length) return buf;
      throw new Error('La descarga desde WhatsApp llegó vacía');
    } catch (e) {
      ultimoError = e;
      const statusTxt = e?.output?.statusCode ?? e?.status ?? '?';
      console.error(`⚠️  Descarga de media intento ${intento}/2 falló [status ${statusTxt}]:`, e.message);
      if (intento < 2) await new Promise((r) => setTimeout(r, 800));
    }
  }
  throw ultimoError || new Error('No se pudo descargar la imagen/video desde WhatsApp');
}

// ---------------- Utilidades de envío ----------------
async function enviar(sock, jid, texto, opciones = {}) {
  return sock.sendMessage(jid, { text: texto, ...opciones });
}

async function enviarConImagen(sock, jid, imagen, texto, opciones = {}) {
  const buf = await imagenCacheada(imagen);
  if (buf) {
    return sock.sendMessage(jid, { image: buf, caption: texto, ...opciones });
  }
  return sock.sendMessage(jid, { text: texto, ...opciones });
}

async function enviarPresentacionBot(sock, groupJid) {
  const caption =
    `${config.presentationText || 'Soy Arima Kishou, el mejor bot de gestión del mundo y gratis'}\n\n` +
    `${config.creatorCredit || 'By Joji Fan x Friends'}\n\n` +
    `Escribe *${PREFIX}menu* para ver todos mis comandos.`;
  try {
    const videoPath = config.welcomeVideo ? path.resolve(config.welcomeVideo) : '';
    if (videoPath && fs.existsSync(videoPath)) {
      const video = fs.readFileSync(videoPath);
      await sock.sendMessage(groupJid, { video, caption, gifPlayback: false });
      return;
    }
  } catch (e) {
    console.error('⚠️  No pude enviar el vídeo de presentación, envío imagen:', e.message);
  }
  // Respaldo: imagen del menú con el mismo texto
  await enviarConImagen(sock, groupJid, config.menuImage, caption);
}

async function borrarMensaje(sock, msg) {
  try {
    const key = msg.key;
    if (!key || !key.remoteJid || !key.id) return false;
    await sock.sendMessage(key.remoteJid, { delete: key });
    return true;
  } catch (e) {
    console.error('⚠️  No pude borrar un mensaje:', e.message);
    return false;
  }
}


// ¿El participante/usuario es el propio bot? (Baileys v7 usa LID o teléfono según el grupo)
function esElBot(sock, p) {
  const me = sock.user || {};
  const idsBot = [me.id, me.lid, me.phoneNumber].filter(Boolean).map((x) => U.normJid(x));
  const idsP = [p && p.id, p && p.lid, p && p.phoneNumber].filter(Boolean).map((x) => U.normJid(x));
  if (!idsBot.length || !idsP.length) return false;
  return idsP.some((x) => idsBot.includes(x));
}

function esAdminDelGrupo2(participantes, sock) {
  return (participantes || []).some(
    (x) => esElBot(sock, x) && (x.admin === 'admin' || x.admin === 'superadmin' || x.isAdmin || x.isSuperAdmin)
  );
}

// ---------------- Permisos ----------------
function esDuenio(jid, sock, altJid) {
  const candidatos = [jid, altJid].filter(Boolean).map((x) => U.normJid(x));
  if (config.ownerNumber) {
    const duenio = U.normJid(config.ownerNumber + '@s.whatsapp.net');
    if (candidatos.includes(duenio)) return true;
  }
  // Si el bot esta conectado con TU numero, tu eres el duenio aunque no pongas ownerNumber
  if (sock && sock.user) {
    const mios = [sock.user.id, sock.user.lid, sock.user.phoneNumber].filter(Boolean).map((x) => U.normJid(x));
    if (candidatos.some((c) => mios.includes(c))) return true;
  }
  return false;
}

function esAdminDelGrupo(participantes, jid, altJid) {
  const ids = [jid, altJid].filter(Boolean).map((x) => U.normJid(x));
  const p = (participantes || []).find((x) =>
    [x.id, x.lid, x.phoneNumber].filter(Boolean).some((y) => ids.includes(U.normJid(y)))
  );
  return !!(p && (p.admin === 'admin' || p.admin === 'superadmin' || p.isAdmin || p.isSuperAdmin));
}

function esSuperAdmin(participantes, jid, altJid) {
  const ids = [jid, altJid].filter(Boolean).map((x) => U.normJid(x));
  const p = (participantes || []).find((x) =>
    [x.id, x.lid, x.phoneNumber].filter(Boolean).some((y) => ids.includes(U.normJid(y)))
  );
  return !!(p && (p.admin === 'superadmin' || p.isSuperAdmin));
}

function nombreVisible(dbUser, fallback) {
  if (dbUser && dbUser.apodo) return dbUser.apodo;
  if (dbUser && dbUser.titulo) return dbUser.titulo + ' · ' + fallback;
  return fallback;
}

function insignias(user) {
  const out = [];
  if (db.hasItem(user._jid, 'vip')) out.push('⭐ VIP');
  if (db.hasItem(user._jid, 'marco')) out.push('🖼️ Marco dorado');
  if (db.hasItem(user._jid, 'antimute')) out.push('🛡️ Anti-Mute');
  if (db.hasItem(user._jid, 'escudo')) out.push('🔰 Escudo x' + (user.escudos || 0));
  return out.length ? '\n🏅 ' + out.join(' · ') : '';
}

// ---------------- Textos ----------------
function textoMenu() {
  const lineas = [
    `*✨ ${config.botName} ✨*`,
    `_${config.presentationText || config.botTheme}_`,
    '',
    `👑 Dueño: *${config.ownerName}*`,
    `Prefijos: *${PREFIXES.join(' ')}*`,
    `Puedes usar cualquiera: ${PREFIXES.map((pf) => pf + 'menu').join('  ')}`,
    '',
    '*📋 MENÚ PRINCIPAL*',
    '',
    '*ℹ️ Información*',
    `${PREFIX}menu — Muestra este menú`,
    `${PREFIX}ping — Velocidad del bot`,
    `${PREFIX}grupo — Información del grupo`,
    `${PREFIX}creditos — Ver tus créditos`,
    '',
    '*👥 Grupo y actividad*',
    `${PREFIX}fantasmas — Miembros que nunca escriben`,
    `${PREFIX}actividad — Más y menos activos`,
    `${PREFIX}todos — Menciona a todos`,
    '',
    '*🛡️ Moderación (solo admins)*',
    `${PREFIX}kickfantasmas — Expulsa fantasmas (con confirmación)`,
    `${PREFIX}mute @usuario — Silencia a un usuario`,
    `${PREFIX}unmute @usuario — Quita el silencio`,
    `${PREFIX}kick @usuario — Expulsa a un usuario`,
    `${PREFIX}antilink on/off — Activa/desactiva anti-links`,
    '',
    '*🎰 Créditos y juegos*',
    `${PREFIX}ruleta [cantidad] — Ruleta para ganar o perder créditos`,
    `${PREFIX}diario — Recompensa diaria gratis`,
    `${PREFIX}tienda — Tienda de objetos`,
    `${PREFIX}comprar [número] — Comprar en la tienda`,
    '',
    '*🎨 Creatividad*',
    `${PREFIX}img [descripción] — Genera una imagen con IA`,
    `   _(también: responde a un mensaje con ${PREFIX}img)_`,
    `${PREFIX}sticker — Convierte una imagen en sticker`,
    `   _(responde a una imagen con ${PREFIX}sticker)_`,
    `${PREFIX}play [canción] — Descarga y envía una canción 🎵`,
    `${PREFIX}buscar [canción] — Busca una canción sin descargarla`,
    `${PREFIX}cancion [canción] — Igual que ${PREFIX}play`,
    '',
    `💡 Escribe *${PREFIX}menu* cuando quieras ver esto de nuevo.`,
    `📋 Escribe *${PREFIX}allmenu* para ver TODOS los comandos.`,
    '',
    `_${config.creatorCredit || 'By Joji Fan x Friends'}_`,
  ];
  return lineas.join('\n');
}

function textoTienda() {
  const lineas = [
    `*🛒 TIENDA — ${config.botName} *`,
    `Gasta tus créditos en objetos exclusivos.`,
    `Compra con: ${PREFIX}comprar [número]`,
    '',
  ];
  for (const it of config.shop) {
    const dur = it.duracionDias ? ` (${it.duracionDias} días)` : '';
    lineas.push(`*${it.id}.* ${it.nombre}${dur} — 💰 ${it.precio} créditos`);
    lineas.push(`    ${it.descripcion}`);
  }
  lineas.push('');
  lineas.push(`Ejemplo: ${PREFIX}comprar 1`);
  lineas.push(`Para apodo/título: ${PREFIX}comprar 3 MiApodo`);
  return lineas.join('\n');
}

// ---------------- Ruleta ----------------
function girarRuleta(apuesta) {
  // Rueda de premios: [emoji, multiplicador, texto]
  const rueda = [
    ['🍒', 0, '¡Sin premio!'],
    ['🍋', 0.5, 'Reembolso parcial'],
    ['🍊', 1, 'Recuperas tu apuesta'],
    ['🍇', 1.5, '¡Bien jugado!'],
    ['🔔', 2, '¡Doble!'],
    ['💎', 3, '¡Jackpot!'],
    ['⭐', 5, '¡JACKPOT MAYOR!'],
    ['💀', -1, '¡Perdiste todo lo apostado!'],
  ];
  const pesos = [22, 18, 16, 14, 12, 8, 3, 7]; // suma 100
  let r = Math.random() * 100;
  let idx = 0;
  for (let i = 0; i < pesos.length; i++) {
    if (r < pesos[i]) { idx = i; break; }
    r -= pesos[i];
  }
  const [emoji, mult, texto] = rueda[idx];
  let cambio;
  if (mult === -1) cambio = -apuesta;
  else if (mult === 0) cambio = -apuesta;
  else cambio = Math.floor(apuesta * mult) - apuesta;
  if (mult === 0 && texto === '¡Sin premio!') cambio = -apuesta;
  if (mult === 0.5) cambio = -Math.ceil(apuesta * 0.5);
  return { emoji, mult, texto, cambio };
}

function animacionRuleta() {
  const símbolos = ['🍒', '🍋', '🍊', '🍇', '🔔', '💎', '⭐', '💀', '7️⃣'];
  const fila = () => {
    const a = símbolos[Math.floor(Math.random() * símbolos.length)];
    const b = símbolos[Math.floor(Math.random() * símbolos.length)];
    const c = símbolos[Math.floor(Math.random() * símbolos.length)];
    return `🎰 [ ${a} | ${b} | ${c} ]`;
  };
  return [fila(), fila(), fila()].join('\n');
}

// ---------------- Detección de spam ----------------
function detectarSpam(grupoJid, userJid, texto) {
  const clave = grupoJid + '|' + userJid;
  const ahora = Date.now();
  const historial = (mem.spam[clave] || []).filter((h) => ahora - h.ts < 120000);
  historial.push({ ts: ahora, texto: U.normalizarTexto(texto) });
  mem.spam[clave] = historial;

  const umbral = config.spamThreshold || 5;
  const ventanaRapida = historial.filter((h) => ahora - h.ts <= (config.spamWindowSec || 10) * 1000);
  if (ventanaRapida.length >= umbral) return true;

  const ventanaRep = historial.filter((h) => ahora - h.ts <= (config.spamRepeatWindowSec || 60) * 1000);
  if (ventanaRep.length >= umbral) {
    const conteo = {};
    for (const h of ventanaRep) {
      if (!h.texto) continue;
      conteo[h.texto] = (conteo[h.texto] || 0) + 1;
      if (conteo[h.texto] >= umbral) return true;
    }
  }
  return false;
}

// Mensaje interno desempaquetando ephemeral/viewOnce (para leer contextInfo
// cuando el chat tiene mensajes temporales activados).
function mensajeInterno(msg) {
  let m = msg && msg.message ? msg.message : {};
  for (let i = 0; i < 5; i++) {
    const inner =
      m.ephemeralMessage?.message ||
      m.viewOnceMessage?.message ||
      m.viewOnceMessageV2?.message ||
      m.viewOnceMessageV2Extension?.message ||
      m.documentWithCaptionMessage?.message ||
      null;
    if (!inner) break;
    m = inner;
  }
  return m;
}

// ---------------- Extraer objetivo (@mención o respuesta a un mensaje) ----------------
// Orden: 1) respuesta a un mensaje (contextInfo.participant / participantPn),
//        2) @mención en el comando, 3) número escrito en el texto.
function objetivoDe(msg, texto) {
  const m = mensajeInterno(msg);
  const ctx =
    m.extendedTextMessage?.contextInfo ||
    m.imageMessage?.contextInfo ||
    m.videoMessage?.contextInfo ||
    m.documentMessage?.contextInfo ||
    null;
  // 1) Respondiste al mensaje de alguien: ese es el objetivo.
  const respPn = ctx?.participantPn;
  if (respPn) return U.normJid(respPn);
  if (ctx?.participant) return U.normJid(ctx.participant);
  // 2) @mencion en el comando (en grupos LID puede venir el alterno PN).
  const mencionados = ctx?.mentionedJid || [];
  if (mencionados.length) {
    const alt = ctx.mentionedJidAlt || [];
    const elegido = alt[0] && String(alt[0]).endsWith('@s.whatsapp.net') ? alt[0] : mencionados[0];
    return U.normJid(elegido);
  }
  // 3) Numero escrito en el texto.
  const args = String(texto || '').trim().split(/\s+/).slice(1);
  for (const a of args) {
    const limpio = a.replace(/[^0-9]/g, '');
    if (limpio.length >= 7) return limpio + '@s.whatsapp.net';
  }
  return null;
}

// Objetivo completo: devuelve { pn, lid, principal } para guardar mutes por
// ambas claves (telefono y LID), porque en Baileys v7 un mismo usuario llega
// unas veces como @s.whatsapp.net y otras como @lid.
function objetivoCompleto(msg, texto) {
  const m = mensajeInterno(msg);
  const ctx =
    m.extendedTextMessage?.contextInfo ||
    m.imageMessage?.contextInfo ||
    m.videoMessage?.contextInfo ||
    m.documentMessage?.contextInfo ||
    null;
  let pn = null;
  let lid = null;
  const tomar = (jid) => {
    if (!jid) return;
    const n = U.normJid(jid);
    if (n.endsWith('@s.whatsapp.net')) pn = pn || n;
    else if (n.endsWith('@lid')) lid = lid || n;
    else if (!lid) lid = n;
  };
  tomar(ctx?.participantPn);
  tomar(ctx?.participant);
  const mencionados = ctx?.mentionedJid || [];
  const altM = ctx?.mentionedJidAlt || [];
  if (mencionados.length) {
    tomar(altM[0]);
    tomar(mencionados[0]);
  }
  if (!pn && !lid) {
    const t = objetivoDe(msg, texto);
    tomar(t);
  }
  return { pn, lid, principal: pn || lid };
}

function clavesDeUsuario(sock, target, participantes) {
  const claves = new Set();
  if (target) claves.add(U.normJid(target));
  const lista = Array.isArray(participantes) ? participantes : [];
  const p = lista.find((x) =>
    [x.id, x.lid, x.phoneNumber].filter(Boolean).some((y) => U.sameUser(y, target))
  );
  if (p) {
    [p.id, p.lid, p.phoneNumber].filter(Boolean).forEach((y) => claves.add(U.normJid(y)));
  }
  return [...claves].filter(Boolean);
}

// ---------------- Arranque / conexión ----------------
async function pedirNumero() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const pregunta = (q) => new Promise((res) => rl.question(q, res));
  console.log('\n==================================================');
  console.log('  🔐 No hay sesión guardada. Vinculación por código');
  console.log('==================================================');
  console.log('Escribe el número de WhatsApp que actuará como bot.');
  console.log('Incluye el código de país, sin "+", sin espacios.');
  console.log('Ejemplos:  México 5215512345678 · España 34612345678');
  let numero = '';
  while (!numero || numero.replace(/\D/g, '').length < 10) {
    const respuesta = await pregunta('\n📱 Número (con código de país): ');
    numero = (respuesta || '').replace(/\D/g, '');
    if (numero.length < 10) console.log('⚠️  Ese número parece incompleto. Inténtalo de nuevo.');
  }
  rl.close();
  return numero;
}

let reconectando = false;
async function connectToWhatsApp() {
  const sessionPath = path.resolve(config.sessionFolder);
  fs.mkdirSync(sessionPath, { recursive: true });
  const { state, saveCreds } = await useMultiFileAuthState(sessionPath);
  const { version, isLatest } = await fetchLatestBaileysVersion();
  console.log(`✅ Baileys v7 · versión de WhatsApp Web ${version.join('.')} (latest: ${isLatest})`);

  const sock = makeWASocket({
    version,
    logger: pino({ level: 'silent' }),
    printQRInTerminal: false,
    auth: state,
    browser: ['Arima Kishou', 'Chrome', '120.0.0'],
    connectTimeoutMs: 60000,
    defaultQueryTimeoutMs: 60000,
    keepAliveIntervalMs: 10000,
  });

  sock.ev.on('creds.update', saveCreds);

  let codigoPedido = false;
  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr && !sock.authState.creds.registered && !codigoPedido) {
      codigoPedido = true;
      try {
        let numero = process.env.BOT_NUMBER ? process.env.BOT_NUMBER.replace(/\D/g, '') : '';
        if (!numero) numero = await pedirNumero();
        console.log('\n📲 Pidiendo código de emparejamiento para +' + numero + ' ...');
        // Pequeña espera: WhatsApp necesita que la conexión esté lista.
        await new Promise((r) => setTimeout(r, 3000));
        const codigo = await sock.requestPairingCode(numero);
        const bonito = codigo.match(/.{1,4}/g).join('-');
        console.log('\n==================================================');
        console.log('  🔑 CÓDIGO DE EMPAREJAMIENTO (8 dígitos):');
        console.log('        ' + bonito);
        console.log('==================================================');
        console.log('En tu teléfono: WhatsApp → Ajustes → Dispositivos vinculados');
        console.log('→ Vincular con número de teléfono → escribe el código.');
        console.log('El código caduca rápido: úsalo enseguida.\n');
      } catch (e) {
        console.error('❌ Error al pedir el código:', e.message);
        console.log('💡 Revisa el número e inténtalo de nuevo reiniciando el bot.');
        codigoPedido = false;
      }
    }

    if (connection === 'open') {
      console.log('\n🟢 ¡Bot conectado como ' + (sock.user?.id || 'usuario') + '!');
      console.log(`   Prefijo: ${PREFIX} · Escribe ${PREFIX}menu en cualquier chat.\n`);
    }

    if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const debeReconectar = statusCode !== DisconnectReason.loggedOut;
      console.log('🔴 Conexión cerrada. Código:', statusCode, '· Reconectar:', debeReconectar);
      if (debeReconectar && !reconectando) {
        reconectando = true;
        console.log('⏳ Reconectando en 5 segundos...');
        setTimeout(async () => {
          reconectando = false;
          try { await connectToWhatsApp(); }
          catch (e) { console.error('❌ Error al reconectar:', e.message); }
        }, 5000);
      } else if (!debeReconectar) {
        console.log('⚠️  Sesión cerrada (loggedOut). Borra la carpeta ./session y vuelve a vincular.');
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    // 'notify' = mensajes nuevos en vivo (los unicos que se moderan).
    // 'append' = historial reciente: SOLO se acepta si es un comando tuyo
    // (fromMe) reciente, para que puedas probar el bot con tu numero.
    // NUNCA se borra ni se silencia a nadie por mensajes del historial.
    if (type !== 'notify' && type !== 'append') return;
    for (const msg of messages) {
      try {
        // Guardar datos de media (rescate view-once). Solo guarda
        // referencias (url/directPath/mediaKey), no descarga nada.
        // Tambien en 'append' (historial) para poblar la cache al encender.
        guardarMediaReciente(msg);
        if (type === 'append') {
          if (!msg.key.fromMe) continue;
          const txtA = extraerTextoMensaje(msg);
          if (!detectarPrefijo(String(txtA).trim())) continue;
          const tsA = (msg.messageTimestamp || 0) * 1000;
          if (tsA && Date.now() - tsA > 120000) continue;
        }
        await manejarMensaje(sock, msg);
      } catch (e) {
        console.error('⚠️  Error procesando un mensaje:', e.message);
      }
    }
  });

  sock.ev.on('group-participants.update', async (update) => {
    try {
      const { id: groupJid, participants, action } = update;
      const g = db.getGroup(groupJid);
      const meta = await obtenerMetaGrupo(sock, groupJid).catch(() => null);
      for (const p of participants) {
        const userJid = U.normJid(p.id || p.lid || p.phoneNumber || '');
        const botJidRaw = sock.user?.id ? U.normJid(sock.user.id) : '';
        const botJid = botJidRaw.includes('@') ? botJidRaw : botJidRaw + '@s.whatsapp.net';
        // El bot entra al grupo (o lo hacen admin): manda el VÍDEO de presentación
        if ((action === 'add' || action === 'promote') && esElBot(sock, p)) {
          try {
            const meta2 = await obtenerMetaGrupo(sock, groupJid, true).catch(() => null);
            const soyAdmin = meta2 ? esAdminDelGrupo2(meta2.participants || [], sock) : true;
            if (soyAdmin || !meta2 || action === 'promote') {
              await enviarPresentacionBot(sock, groupJid);
            } else {
              await enviar(sock, groupJid, `${config.presentationText || 'Soy Arima Kishou, el mejor bot de gestión del mundo y gratis'}\n\n${config.creatorCredit || 'By Joji Fan x Friends'}\n\n⚠️ Hazme admin y te mando mi vídeo de presentación.`);
            }
          } catch (e) {
            console.error('⚠️ Error en la presentación del bot:', e.message);
          }
          continue;
        }
        if (action === 'add') {
          if (db.yaFueSaludado(groupJid, userJid)) continue;
          db.marcarSaludado(groupJid, userJid);
          if (!g.bienvenida) continue;
          const nombre = p.notify || p.name || U.jidNumber(userJid);
          const textoPersonal = g.bienvenidaTexto
            ? String(g.bienvenidaTexto).replace(/@usuario/g, '@' + U.jidNumber(userJid)).replace(/\[grupo\]/g, meta?.subject || 'el grupo')
            : null;
          const texto =
            textoPersonal ||
            `👋 ¡Bienvenido/a al grupo, *${nombre}*! @${U.jidNumber(userJid)}\n\n` +
            `Soy *${config.botName}* (${config.botTheme}).\n` +
            `Escribe *${PREFIX}menu* para ver todo lo que puedo hacer. 🎉`;
          await enviarConImagen(sock, groupJid, config.welcomeImage, texto, { mentions: [userJid] });
        } else if (action === 'remove') {
          if (!g.despedida) continue;
          const nombre = p.notify || p.name || U.jidNumber(userJid);
          await enviar(sock, groupJid, `👋 *${nombre}* (@${U.jidNumber(userJid)}) salió del grupo. ¡Hasta pronto!`);
        }
      }
      void meta;
      // Refrescar caché para los próximos mensajes
      obtenerMetaGrupo(sock, groupJid, true).catch(() => {});
    } catch (e) {
      console.error('⚠️  Error en group-participants.update:', e.message);
    }
  });

  return sock;
}

// ---------------- Helpers de comandos extendidos ----------------
function fmtNum(n) {
  return Math.floor(n || 0).toLocaleString('es-ES');
}

function fmtDur(ms) {
  if (!ms || ms <= 0) return 'listo';
  const s = Math.floor(ms / 1000);
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  if (m < 60) return m + 'm ' + (s % 60) + 's';
  return Math.floor(m / 60) + 'h ' + (m % 60) + 'm';
}

function packIdDe(nombre) {
  return String(nombre || 'mi-pack').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'mi-pack';
}


function textoMenuCorto() {
  const P = PREFIX;
  const sep = '┄┄┄┄┄┄┄┄┄┄';
  return [
    `✨ *${config.botName} ✨*`,
    `_${config.presentationText || config.botTheme}_`,
    '',
    `👑 Dueño: *${config.ownerName}*`,
    `Prefijos: *${PREFIXES.join(' ')}*`,
    sep,
    '*📋 MENÚ PRINCIPAL*',
    sep,
    '',
    '*ℹ️ INFO*',
    `${P}menu — Este menú`,
    `${P}allmenu — Todos los comandos`,
    `${P}ping — Velocidad del bot`,
    '',
    '*👥 GRUPO*',
    `${P}grupo — Info del grupo`,
    `${P}actividad — Más activos`,
    `${P}fantasmas — Quiénes no escriben`,
    '',
    '*🛡️ MODERACIÓN*',
    `${P}mute @user — Silenciar`,
    `${P}unmute @user — Quitar silencio`,
    `${P}warn @user — Advertir`,
    `${P}kick @user — Expulsar`,
    `${P}antilink on/off — Anti-links`,
    '_(Mute/warn/kick también al responder)_',
    '',
    '*💰 ECONOMÍA*',
    `${P}balance — Tus créditos`,
    `${P}diario — Recompensa diaria`,
    `${P}ruleta — Apostar créditos`,
    `${P}tienda — Ver la tienda`,
    '',
    '*🤖 IA*',
    `${P}ia [pregunta] — Chat con IA`,
    `${P}img [descripción] — Imagen con IA`,
    '',
    '*🏷️ STICKERS*',
    `${P}sticker — Imagen/vídeo a sticker`,
    `${P}toimg — Sticker a imagen`,
    '',
    '*🎵 MÚSICA Y DESCARGAS*',
    `${P}play [canción] — Enviar canción`,
    `${P}tiktok [link] — Descargar vídeo`,
    '',
    sep,
    `📋 *${P}allmenu* = TODOS los comandos`,
    '',
    `_${config.creatorCredit || 'By Joji Fan x Friends'}_`,
  ].join('\n');
}

function textoAllMenu() {
  const P = PREFIX;
  const sep = '┄┄┄┄┄┄┄┄┄┄┄┄┄┄';
  return [
    `✨ *${config.botName} — MENÚ COMPLETO* ✨`,
    `_${config.presentationText || config.botTheme}_`,
    `👑 Dueño: *${config.ownerName}*`,
    `Prefijo principal: *${P}*  ·  Multiprefijos: ${PREFIXES.join(' ')}`,
    `Menú corto: ${P}menu  ·  Este menú: ${P}allmenu`,
    sep,
    'Aquí están *TODOS* los comandos por categoría.',
    'Puedes usar cualquier prefijo: . / ! # $ …',
    sep,
    '',
    '*🎌 ANIME*',
    `${P}hug ${P}kiss ${P}pat ${P}slap ${P}punch`,
    `${P}bite ${P}dance ${P}cry ${P}laugh ${P}angry`,
    `${P}sad ${P}happy ${P}blush ${P}wave ${P}wink`,
    `${P}kill ${P}bully ${P}cuddle ${P}snuggle ${P}love`,
    `${P}shy ${P}sleep ${P}eat ${P}run ${P}scared`,
    `${P}bored ${P}clap ${P}coffee ${P}sing ${P}tickle`,
    `${P}scream ${P}push ${P}jump ${P}stare ${P}comfort`,
    `${P}blowkiss ${P}kisscheek ${P}highfive ${P}handhold ${P}bonk`,
    `${P}lick`,
    '_(También: morder · triste · feliz · amor · tímido · comer · correr · aburrido · café · beso)_',
    sep,
    '',
    '*⬇️ DESCARGAS*',
    `${P}tiktok ${P}facebook ${P}instagram ${P}play ${P}play2`,
    `${P}mp3 ${P}mp4 ${P}spotify`,
    '_(También: tt · fb · ig · reel · sp — pega el link o el nombre)_',
    sep,
    '',
    '*💰 ECONOMÍA*',
    `${P}balance ${P}daily ${P}work ${P}steal ${P}slot`,
    `${P}ruleta ${P}coinflip ${P}ppt ${P}fish ${P}hunt`,
    `${P}mine ${P}crime ${P}pay ${P}deposit ${P}withdraw`,
    `${P}baltop ${P}math ${P}cooldowns`,
    `${P}creditos ${P}tienda ${P}comprar`,
    '_(También: bal · diario · w · robar · rt · cf · cazar · dep · pagar · delito)_',
    sep,
    '',
    '*🎴 GACHA*',
    `${P}roll ${P}claim ${P}harem ${P}sell ${P}trade`,
    `${P}vote ${P}waifusboard ${P}topwaifus`,
    `${P}winfo ${P}wimage ${P}ginfo`,
    `${P}miswaifus ${P}givechar ${P}buyc`,
    '_(También: rw · c · vender · cambiar · votar · regalar · tiendawaifus)_',
    sep,
    '',
    '*👥 GRUPO*',
    `${P}promote ${P}demote ${P}warn ${P}warns ${P}delwarn`,
    `${P}mute ${P}unmute ${P}kick ${P}tag ${P}hidetag`,
    `${P}groupinfo ${P}topmensajes ${P}welcome ${P}goodbye ${P}antilink`,
    `${P}adminonly ${P}economy ${P}gacha ${P}setwelcome ${P}setgpname`,
    `${P}setgpdesc ${P}closet ${P}open`,
    `${P}fantasmas ${P}actividad ${P}todos ${P}grupo`,
    `${P}kickfantasmas ${P}mutelist ${P}clear`,
    '_(Mute/warn/kick: menciona o responde un mensaje)_',
    sep,
    '',
    '*🤖 IA*',
    `${P}ia ${P}chatgpt ${P}nano ${P}img`,
    `_(Ej: ${P}ia hola · ${P}nano un gato samurái)_`,
    sep,
    '',
    '*ℹ️ INFO*',
    `${P}menu ${P}allmenu ${P}help ${P}ping ${P}infobot`,
    `${P}status ${P}report ${P}video`,
    `${P}prefijos`,
    sep,
    '',
    '*👤 PERFIL*',
    `${P}profile ${P}level ${P}count ${P}marry ${P}divorce`,
    `${P}setdescription ${P}setbirth ${P}setgenre`,
    `${P}mensajes`,
    '_(También: perfil · nivel · casar · divorciar)_',
    sep,
    '',
    '*🔎 BÚSQUEDA*',
    `${P}pinterest ${P}imagen ${P}img ${P}ytsearch ${P}search`,
    `${P}tiktoksearch ${P}wikipedia`,
    `${P}apk`,
    '_(También: pin · ttsearch · wiki · aptoide)_',
    sep,
    '',
    '*🔌 SOCKETS (sub-bots)*',
    `${P}code ${P}qr ${P}bots ${P}join ${P}setbotname`,
    `${P}setbanner ${P}setpfp ${P}leave ${P}reload`,
    `${P}setimage ${P}setmenubanner ${P}logout`,
    '_(También: unir · salir · setname)_',
    sep,
    '',
    '*🏷️ STICKERS*',
    `${P}sticker ${P}s ${P}toimg ${P}setmeta ${P}newpack`,
    `${P}addsticker ${P}packlist ${P}delsticker`,
    `${P}getpack ${P}pack ${P}stickerpack`,
    '_(Responde a imagen/vídeo con sticker; con audio si es vídeo)_',
    sep,
    '',
    '*🛠️ UTILIDADES*',
    `${P}hd ${P}getpic ${P}pfp ${P}tourl ${P}video`,
    `_(Ej: ${P}video manda el vídeo de presentación)_`,
    sep,
    '',
    `💡 Tip: escribe *${P}menu* para el menú corto.`,
    '',
    `_${config.creatorCredit || 'By Joji Fan x Friends'}_`,
  ].join('\n');
}

function cooldownRestante(ultimo, segundos) {
  const espera = segundos * 1000;
  const resta = espera - (Date.now() - (ultimo || 0));
  return resta > 0 ? resta : 0;
}


// Extrae el texto de un mensaje, desenvolviendo mensajes efimeros/view-once
// (si el chat tiene mensajes temporales activados, el texto viene envuelto).
function extraerTextoMensaje(msg) {
  let m = msg && msg.message ? msg.message : {};
  for (let i = 0; i < 5; i++) {
    const inner =
      m.ephemeralMessage?.message ||
      m.viewOnceMessage?.message ||
      m.viewOnceMessageV2?.message ||
      m.viewOnceMessageV2Extension?.message ||
      m.documentWithCaptionMessage?.message ||
      null;
    if (!inner) break;
    m = inner;
  }
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.documentMessage?.caption ||
    ''
  );
}

// ---------------- Manejador principal de mensajes ----------------
async function manejarMensaje(sock, msg) {
  if (!msg.message) return;
  // Depuracion: muestra tus mensajes propios para confirmar que llegan y se reconocen
  if (msg.key.fromMe) {
    const txtDbg = extraerTextoMensaje(msg);
    console.log(
      '📩 Mensaje propio → de:', msg.key.remoteJid,
      '| participante:', msg.key.participant || '-',
      '| alt:', msg.key.participantAlt || msg.key.remoteJidAlt || '-',
      '| texto:', JSON.stringify(String(txtDbg).slice(0, 60)),
      '| sock.user:', sock.user?.id || sock.user?.phoneNumber || sock.user?.lid || '-'
    );
  }
  const remoteJid = msg.key.remoteJid;
  if (!remoteJid) return;
  const esGrupo = remoteJid.endsWith('@g.us');
  // Baileys v7: en grupos LID el participante viene como @lid y el telefono
  // llega en participantPn / participantAlt. Usamos el PN como sender principal
  // para que permisos, mute y creditos funcionen igual para todos.
  const participanteRaw = esGrupo ? (msg.key.participant || '') : remoteJid;
  const participanteAlt = esGrupo
    ? (msg.key.participantPn || msg.key.participantAlt || '')
    : (msg.key.remoteJidAlt || '');
  const senderRaw =
    participanteAlt && participanteAlt.endsWith('@s.whatsapp.net')
      ? participanteAlt
      : participanteRaw;
  const sender = U.normJid(senderRaw);
  const senderAlt = U.normJid(participanteAlt || participanteRaw);
  if (!sender || sender === 'status@broadcast') return;
  // Mensajes propios (fromMe): si el bot esta conectado con TU numero, tus
  // comandos SI se procesan (eres el duenio probando). Los mensajes que el
  // propio bot envia nunca traen prefijo, asi que no hay bucle.
  // CLAVE: si el mensaje es tuyo (fromMe), eres el duenio SIEMPRE, aunque el
  // numero venga en formato LID y no coincida. Asi ningun mute/spam/antilink
  // puede frenar tus comandos cuando pruebas el bot con tu numero.
  const soyDuenio = msg.key.fromMe || esDuenio(sender, sock, senderAlt);
  if (msg.key.fromMe && !soyDuenio) {
    const textoPrevio = extraerTextoMensaje(msg);
    if (!detectarPrefijo(String(textoPrevio).trim())) return;
  }

  const textoCrudo = extraerTextoMensaje(msg);
  const texto = textoCrudo.trim();
  const prefijoUsado = detectarPrefijo(texto);
  const esComando = !!prefijoUsado;
  // Mensaje del historial (no en vivo): no se borra, no cuenta para spam/mute.
  const tsMsg = (msg.messageTimestamp || 0) * 1000;
  const esHistorial = tsMsg > 0 && (Date.now() - tsMsg > 120000);
  const user = db.getUser(sender, config.startingCredits);

  // ---- Contexto del grupo (si aplica) ----
  let grupo = null;
  let meta = null;
  let participantes = [];
  if (esGrupo) {
    grupo = db.getGroup(remoteJid);
    meta = await obtenerMetaGrupo(sock, remoteJid).catch(() => null);
    participantes = meta?.participants || [];

    // Actividad + créditos por escribir (en grupo)
    db.registrarActividad(remoteJid, sender);
    const xpRes = db.sumarXP(sender, 1);
    if (xpRes.subio) {
      const uXp = db.getUser(sender, config.startingCredits);
      uXp.creditos += 50;
      db.saveNow();
      await enviar(sock, remoteJid, `🎉 @${U.jidNumber(sender)} ¡subió al *nivel ${xpRes.nivel}* y ganó +50 créditos!`, { mentions: [sender] });
    }
    const ahora = Date.now();
    if (ahora - (user.ultimaGanancia || 0) >= (config.creditEarnCooldownSec || 60) * 1000) {
      user.creditos += config.creditsPerMessage || 2;
      user.ultimaGanancia = ahora;
    }

    // ¿Está muteado? (se busca por telefono PN y por LID, da igual el formato)
    const muteExpira =
      db.muteInfo(remoteJid, sender) ?? db.muteInfo(remoteJid, senderAlt);
    const estaMuteado = muteExpira !== null && muteExpira !== undefined;
    if (estaMuteado && !soyDuenio) {
      if (!esHistorial) await borrarMensaje(sock, msg);
      // Si el mute era temporal y ya expiró, muteInfo ya lo limpió.
      return;
    }

    // Anti-spam (solo si el anti-spam global está activo y no es admin/dueño)
    const esAdmin = esAdminDelGrupo(participantes, sender, senderAlt);
    if (!esHistorial && config.antiSpamEnabled && !esAdmin && !soyDuenio && !db.hasItem(sender, 'antimute')) {
      if (detectarSpam(remoteJid, sender, texto)) {
        const minutos = config.spamMuteMinutes || 5;
        db.mutear(remoteJid, sender, minutos);
        await borrarMensaje(sock, msg);
        await enviar(
          sock, remoteJid,
          `🔇 @${U.jidNumber(sender)} fue silenciado ${minutos} minutos por spam.`,
          { mentions: [sender] }
        );
        return;
      }
    }

    // Anti-links (configurable por grupo, solo admins lo activan)
    if (!esHistorial && grupo.antilink && texto && U.tieneLink(texto) && !esAdmin && !soyDuenio) {
      await borrarMensaje(sock, msg);
      await enviar(
        sock, remoteJid,
        `🔗 @${U.jidNumber(sender)}, los enlaces no están permitidos en este grupo.`,
        { mentions: [sender] }
      );
      return;
    }
  } else {
    // Chat privado: asegura créditos del usuario
    db.getUser(sender, config.startingCredits);
  }

  if (!esComando) {
    return; // los créditos/actividad se guardan solos cada pocos segundos
  }

  // ---- Votos rápidos sí/no (sistema /vote) ----
  if (esGrupo && (texto === 'sí' || texto === 'si' || texto === 'no')) {
    const votosG = db.getVotosGrupo(remoteJid);
    const abierto = Object.entries(votosG).find(([, v]) => v.expira > Date.now());
    if (abierto) {
      const [votoId, voto] = abierto;
      const lista = texto === 'no' ? voto.no : voto.si;
      if (!lista.includes(sender)) lista.push(sender);
      db.saveNow();
      await enviar(sock, remoteJid, `🗳️ Voto registrado: *${voto.si.length} sí* · *${voto.no.length} no*\n_${voto.autor}_`);
      void votoId;
    }
    return;
  }

  // ---- Parseo del comando ----
  const partes = texto.slice((prefijoUsado || PREFIX).length).trim().split(/\s+/);
  const comando = (partes[0] || '').toLowerCase();
  const args = partes.slice(1);
  const argsTexto = texto.slice((prefijoUsado || PREFIX).length + (partes[0] || '').length).trim();

  const esAdmin = esGrupo ? esAdminDelGrupo(participantes, sender, senderAlt) : false;
  const esDuenioFlag = soyDuenio;

  const soloGrupo = async () => {
    if (!esGrupo) { await enviar(sock, remoteJid, '⚠️ Este comando solo funciona dentro de un grupo.'); return true; }
    return false;
  };
  const soloAdmin = async () => {
    if (!esGrupo) { await enviar(sock, remoteJid, '⚠️ Este comando solo funciona dentro de un grupo.'); return true; }
    if (!esAdmin && !esDuenioFlag) { await enviar(sock, remoteJid, '🛡️ Solo los administradores del grupo pueden usar este comando.'); return true; }
    return false;
  };

  // ---- Respuesta al reto de matemáticas (.math) ----
  if (mem.respuestaMath && mem.respuestaMath.grupo === remoteJid && Date.now() < mem.respuestaMath.expira) {
    const numResp = parseInt(texto.replace(/[^0-9-]/g, ''), 10);
    if (!Number.isNaN(numResp) && /^-?\d+$/.test(texto.trim())) {
      if (numResp === mem.respuestaMath.respuesta) {
        user.creditos += 25;
        db.saveNow();
        await enviar(sock, remoteJid, `🧮 ¡Correcto! +25 créditos 🎉`);
      } else {
        await enviar(sock, remoteJid, `🧮 ¡Ups! La respuesta era *${mem.respuestaMath.respuesta}*.`);
      }
      mem.respuestaMath = null;
      return;
    }
  }
  if (mem.respuestaMath && Date.now() >= mem.respuestaMath.expira) mem.respuestaMath = null;

  // ---- Bloqueos por grupo (adminonly / gacha / economía) ----
  if (esGrupo && grupo && grupo.adminOnly && !esAdmin && !esDuenioFlag) {
    const libres = ['ping', 'menu', 'ayuda', 'prefijos'];
    if (!libres.includes(comando)) {
      await enviar(sock, remoteJid, '🔒 Este grupo está en modo *solo-admins*: solo ellos pueden usar comandos ahora.');
      return;
    }
  }
  const comandosGacha = ['roll', 'rw', 'claim', 'c', 'harem', 'miswaifus', 'sell', 'vender', 'trade', 'cambiar', 'buychar', 'buyc', 'tiendawaifus', 'wshop', 'givechar', 'regalar', 'winfo', 'charinfo', 'wimage', 'charimage', 'waifusboard', 'topwaifus'];
  const comandosEconomia = ['balance', 'bal', 'work', 'w', 'steal', 'rob', 'robar', 'slot', 'coinflip', 'cf', 'ppt', 'fish', 'pescar', 'hunt', 'cazar', 'mine', 'minar', 'crime', 'delito', 'pay', 'givecoins', 'deposit', 'dep', 'withdraw', 'baltop', 'economyboard', 'cooldowns', 'math', 'matematicas'];
  if (esGrupo && grupo && grupo.gachaOn === false && comandosGacha.includes(comando)) {
    await enviar(sock, remoteJid, '🎴 El gacha está desactivado en este grupo.');
    return;
  }
  if (esGrupo && grupo && grupo.economiaOn === false && comandosEconomia.includes(comando)) {
    await enviar(sock, remoteJid, '💰 La economía está desactivada en este grupo.');
    return;
  }

  switch (comando) {
    // ---------- .video (presentación con vídeo) ----------
    case 'video':
    case 'presentacion':
    case 'presentación':
    case 'bienvenida-video': {
      await enviarPresentacionBot(sock, remoteJid);
      break;
    }

    // ---------- .menu (menu corto con foto) ----------
    case 'menu':
    case 'ayuda':
    case 'help': {
      await enviarConImagen(sock, remoteJid, config.menuImage, textoMenuCorto());
      break;
    }

    // ---------- .allmenu (TODOS los comandos, sin corte) ----------
    case 'allmenu':
    case 'menucompleto':
    case 'comandos': {
      // Menú largo con VÍDEO: primero el vídeo de presentación (con su
      // pie corto) y luego la lista completa en texto aparte, porque el
      // pie de foto/vídeo de WhatsApp corta ~1024 caracteres.
      await enviarPresentacionBot(sock, remoteJid);
      await enviar(sock, remoteJid, textoAllMenu());
      break;
    }

    // ---------- .prefijos ----------
    case 'prefijos':
    case 'prefijo':
    case 'prefix':
    case 'prefixes': {
      await enviar(
        sock, remoteJid,
        `✨ *Prefijos activos de ${config.botName}*\n\nPuedes usar cualquiera de estos prefijos:\n*${PREFIXES.join(' ')}*\n\nEjemplo (todos funcionan igual):\n${PREFIXES.map((pf) => pf + 'menu').join('\n')}\n\n_${config.creatorCredit || 'By Joji Fan x Friends'}_`
      );
      break;
    }

    // ---------- .ping ----------
    case 'ping': {
      const t0 = Date.now();
      const uptimeMin = Math.floor((Date.now() - mem.inicio) / 60000);
      const ms = Date.now() - t0;
      await enviar(
        sock, remoteJid,
        `🏓 *Pong!* Latencia: *${ms} ms*\n⏱️ Bot activo desde hace ${uptimeMin} min.\n💰 Tus créditos: *${user.creditos}*\n\nSi ves esto, los comandos funcionan ✅`
      );
      break;
    }

    // ---------- .grupo ----------
    case 'grupo': {
      if (await soloGrupo()) break;
      const creacion = meta?.creation ? fmtFechaLarga(meta.creation * 1000) : '—';
      const admins = participantes.filter((p) => p.admin).length;
      const textoGrupo = [
        `*👥 Información del grupo*`,
        '',
        `📛 Nombre: *${meta?.subject || '—'}*`,
        `🆔 ID: ${remoteJid}`,
        `👨‍👩‍👧‍👦 Miembros: *${participantes.length}*`,
        `🛡️ Admins: *${admins}*`,
        `📅 Creado: ${creacion}`,
        `🔗 Anti-links: *${grupo.antilink ? 'ACTIVADO' : 'desactivado'}*`,
        `🔇 Silenciados ahora: *${Object.keys(grupo.mutes || {}).length}*`,
      ].join('\n');
      await enviar(sock, remoteJid, textoGrupo);
      break;
    }

    // ---------- .fantasmas ----------
    case 'fantasmas': {
      if (await soloGrupo()) break;
      const lista = calcularFantasmas(grupo, participantes);
      if (!lista.length) {
        await enviar(sock, remoteJid, '👻 ¡No hay fantasmas! Todos han escrito recientemente. 🎉');
        break;
      }
      const lineas = [
        `*👻 FANTASMAS DEL GRUPO*`,
        `(${config.ghostInactiveDays} días sin escribir o nunca)`,
        '',
      ];
      lista.slice(0, 60).forEach((f, i) => {
        lineas.push(`${i + 1}. @${U.jidNumber(f.jid)} — ${f.motivo}`);
      });
      if (lista.length > 60) lineas.push(`…y ${lista.length - 60} más.`);
      lineas.push('');
      lineas.push(`Un admin puede limpiar con ${PREFIX}kickfantasmas`);
      await enviar(sock, remoteJid, lineas.join('\n'), { mentions: lista.slice(0, 60).map((f) => f.jid) });
      break;
    }

    // ---------- .kickfantasmas ----------
    case 'kickfantasmas': {
      if (await soloAdmin()) break;
      const lista = calcularFantasmas(grupo, participantes);
      const expulsables = lista.filter((f) => !esAdminDelGrupo(participantes, f.jid) && !esDuenio(f.jid, sock));
      if (!expulsables.length) {
        await enviar(sock, remoteJid, '👻 No hay fantasmas expulsables (los admins y el dueño nunca se expulsan).');
        break;
      }
      const clave = remoteJid + '|' + sender;
      mem.confirmaciones[clave] = {
        accion: 'kickfantasmas',
        targets: expulsables.map((f) => f.jid),
        expira: Date.now() + 60000,
      };
      const preview = expulsables.slice(0, 15).map((f) => `• @${U.jidNumber(f.jid)}`).join('\n');
      await enviar(
        sock, remoteJid,
        `👻 Se expulsarán *${expulsables.length}* fantasma(s):\n${preview}\n\n` +
        `Responde *sí* para confirmar (tienes 60 segundos) o *no* para cancelar.`,
        { mentions: expulsables.slice(0, 15).map((f) => f.jid) }
      );
      break;
    }

    // ---------- .actividad ----------
    case 'actividad': {
      if (await soloGrupo()) break;
      const entradas = Object.entries(grupo.actividad || {})
        .map(([jid, a]) => ({ jid, n: a.n, ultimo: a.ultimo }))
        .sort((a, b) => b.n - a.n);
      if (!entradas.length) {
        await enviar(sock, remoteJid, '📊 Aún no hay actividad registrada en este grupo.');
        break;
      }
      const top = entradas.slice(0, 10);
      const bajos = entradas.slice(-10).reverse();
      const lineas = [`*📊 ACTIVIDAD DEL GRUPO*`, '', '*🏆 Más activos:*'];
      top.forEach((e, i) => lineas.push(`${i + 1}. @${U.jidNumber(e.jid)} — ${e.n} mensajes`));
      lineas.push('', '*🐌 Menos activos (de los que han escrito):*');
      bajos.forEach((e, i) => lineas.push(`${i + 1}. @${U.jidNumber(e.jid)} — ${e.n} mensajes · último: ${U.fmtFecha(e.ultimo)}`));
      const total = entradas.reduce((s, e) => s + e.n, 0);
      lineas.push('', `💬 Total de mensajes registrados: *${total}*`);
      await enviar(sock, remoteJid, lineas.join('\n'), {
        mentions: [...top, ...bajos].map((e) => e.jid),
      });
      break;
    }

    // ---------- .mute ----------
    case 'mute': {
      if (await soloAdmin()) break;
      const target = objetivoDe(msg, texto);
      if (!target) { await enviar(sock, remoteJid, `⚠️ Menciona a un usuario o responde a su mensaje: ${PREFIX}mute @usuario`); break; }
      if (U.sameUser(target, sender) && !esDuenioFlag) { await enviar(sock, remoteJid, '⚠️ No puedes silenciarte a ti mismo.'); break; }
      if (esDuenio(target, sock)) { await enviar(sock, remoteJid, '👑 No puedo silenciar al dueño del bot.'); break; }
      if (esAdminDelGrupo(participantes, target) && !esDuenioFlag) { await enviar(sock, remoteJid, '🛡️ No puedes silenciar a un admin del grupo.'); break; }
      // Guardar el silencio por telefono (PN) y por LID a la vez
      const objC = objetivoCompleto(msg, texto);
      const clavesM = new Set([
        ...clavesDeUsuario(sock, target, participantes),
        objC.pn,
        objC.lid,
      ].filter(Boolean).map((x) => U.normJid(x)));
      for (const cl of clavesM) db.mutear(remoteJid, cl, 0); // permanente hasta .unmute
      await enviar(sock, remoteJid, `🔇 @${U.jidNumber(target)} fue silenciado. Sus mensajes se borrarán automáticamente.\nPara quitarlo: ${PREFIX}unmute @usuario (o responde a su mensaje con ${PREFIX}unmute)`, { mentions: [target] });
      break;
    }

    // ---------- .unmute ----------
    case 'unmute': {
      if (await soloAdmin()) break;
      const target = objetivoDe(msg, texto);
      if (!target) { await enviar(sock, remoteJid, `⚠️ Menciona a un usuario o responde a su mensaje: ${PREFIX}unmute @usuario`); break; }
      const objU = objetivoCompleto(msg, texto);
      const clavesU = new Set([
        ...clavesDeUsuario(sock, target, participantes),
        objU.pn,
        objU.lid,
        senderAlt,
      ].filter(Boolean).map((x) => U.normJid(x)));
      // Tambien limpiar cualquier clave guardada que sea el mismo numero/LID
      for (const cl of clavesU) db.desmutear(remoteJid, cl);
      await enviar(sock, remoteJid, `🔊 @${U.jidNumber(target)} ya no está silenciado.`, { mentions: [target] });
      break;
    }

    // ---------- .kick ----------
    case 'kick': {
      if (await soloAdmin()) break;
      const target = objetivoDe(msg, texto);
      if (!target) { await enviar(sock, remoteJid, `⚠️ Menciona a un usuario o responde a su mensaje: ${PREFIX}kick @usuario`); break; }
      if (U.sameUser(target, sender) && !esDuenioFlag) { await enviar(sock, remoteJid, '⚠️ No puedes expulsarte a ti mismo.'); break; }
      if (esDuenio(target, sock)) { await enviar(sock, remoteJid, '👑 No puedo expulsar al dueño del bot.'); break; }
      if (esAdminDelGrupo(participantes, target) && !esDuenioFlag) { await enviar(sock, remoteJid, '🛡️ No puedes expulsar a un admin del grupo.'); break; }
      const targetUser = db.getUser(target, config.startingCredits);
      if (db.hasItem(target, 'escudo') && targetUser.escudos > 0 && !esDuenioFlag) {
        targetUser.escudos -= 1;
        db.save();
        await enviar(sock, remoteJid, `🔰 @${U.jidNumber(target)} activó su *Escudo anti-kick* y no fue expulsado. (Escudos restantes: ${targetUser.escudos})`, { mentions: [target] });
        break;
      }
      try {
        await sock.groupParticipantsUpdate(remoteJid, [target], 'remove');
        await enviar(sock, remoteJid, `👢 @${U.jidNumber(target)} fue expulsado del grupo.`, { mentions: [target] });
      } catch (e) {
        await enviar(sock, remoteJid, '❌ No pude expulsar a ese usuario. Revisa que el bot sea admin del grupo.');
      }
      break;
    }

    // ---------- .todos ----------
    case 'todos': {
      if (await soloGrupo()) break;
      const textoTodos = argsTexto
        ? `📢 *${meta?.subject || 'Grupo'}*\n${argsTexto}\n\n` +
          participantes.map((p) => '@' + U.jidNumber(p.id)).join(' ')
        : `📢 Mencionando a todos (${participantes.length} miembros):\n` +
          participantes.map((p) => '@' + U.jidNumber(p.id)).join(' ');
      await enviar(sock, remoteJid, textoTodos, {
        mentions: participantes.map((p) => U.normJid(p.id)),
      });
      break;
    }

    // ---------- .ruleta ----------
    case 'ruleta': {
      const ahora = Date.now();
      const esperaMs = (config.rouletteCooldownSec || 30) * 1000;
      if (ahora - (user.ultimaRuleta || 0) < esperaMs) {
        const resta = U.fmtRestante(esperaMs - (ahora - (user.ultimaRuleta || 0)));
        await enviar(sock, remoteJid, `🎰 Espera *${resta}* para volver a girar la ruleta.`);
        break;
      }
      let apuesta = parseInt((args[0] || '').replace(/\D/g, ''), 10);
      if (!apuesta || apuesta <= 0) apuesta = config.rouletteDefaultBet || 10;
      apuesta = Math.max(config.rouletteMinBet || 5, Math.min(config.rouletteMaxBet || 500, apuesta));
      if (user.creditos < apuesta) {
        await enviar(sock, remoteJid, `💸 No tienes suficientes créditos. Apuesta mínima: ${config.rouletteMinBet}. Tus créditos: *${user.creditos}*\nGana más con ${PREFIX}diario o escribiendo en el grupo.`);
        break;
      }
      user.ultimaRuleta = ahora;
      const res = girarRuleta(apuesta);
      user.creditos += res.cambio;
      if (user.creditos < 0) user.creditos = 0;
      db.saveNow();
      const saldo = res.cambio >= 0
        ? `🎉 *+${res.cambio}* créditos`
        : `💸 *${res.cambio}* créditos`;
      await enviar(
        sock, remoteJid,
        `🎰 *RULETA DE ${config.botName}*\n\n${animacionRuleta()}\n\n${res.emoji} ${res.texto}\n${saldo} (apuesta: ${apuesta})\n💰 Saldo: *${user.creditos}* créditos`
      );
      break;
    }

    // ---------- .creditos ----------
    case 'creditos': {
      const u = db.getUser(sender, config.startingCredits);
      const nombre = nombreVisible(u, msg.pushName || U.jidNumber(sender));
      await enviar(
        sock, remoteJid,
        `💰 *Tus créditos*\n\n👤 ${nombre}\n💳 Saldo: *${u.creditos}* créditos${insignias({ ...u, _jid: sender })}\n\nGasta en la tienda con ${PREFIX}tienda`
      );
      break;
    }

    // ---------- .diario ----------
    case 'diario': {
      const ahora = Date.now();
      const ultimo = user.ultimoDiario || 0;
      const diaMs = 24 * 60 * 60 * 1000;
      if (ahora - ultimo < diaMs) {
        const resta = U.fmtRestante(diaMs - (ahora - ultimo));
        await enviar(sock, remoteJid, `📅 Ya reclamaste tu recompensa diaria. Vuelve en *${resta}*.`);
        break;
      }
      let recompensa = config.dailyReward || 75;
      if (db.hasItem(sender, 'doblediario')) recompensa *= 2;
      user.creditos += recompensa;
      user.ultimoDiario = ahora;
      db.saveNow();
      await enviar(sock, remoteJid, `📅 *Recompensa diaria:* +${recompensa} créditos${db.hasItem(sender, 'doblediario') ? ' (¡doble por tu pase! 🎁)' : ''}\n💰 Saldo: *${user.creditos}* créditos`);
      break;
    }

    // ---------- .tienda ----------
    case 'tienda': {
      await enviar(sock, remoteJid, textoTienda() + `\n\n💰 Tus créditos: *${user.creditos}*`);
      break;
    }

    // ---------- .comprar ----------
    case 'comprar': {
      const id = parseInt((args[0] || '').replace(/\D/g, ''), 10);
      const item = config.shop.find((s) => s.id === id);
      if (!item) {
        await enviar(sock, remoteJid, `⚠️ Especifica un número válido de la tienda.\nEjemplo: ${PREFIX}comprar 1\nVer la tienda: ${PREFIX}tienda`);
        break;
      }
      if (user.creditos < item.precio) {
        await enviar(sock, remoteJid, `💸 Te faltan créditos. *${item.nombre}* cuesta ${item.precio} y tienes ${user.creditos}.`);
        break;
      }
      const resto = argsTexto.replace(/^\S+\s*/, '').trim();

      if (item.tipo === 'apodo' || item.tipo === 'titulo') {
        if (!resto) {
          await enviar(sock, remoteJid, `✏️ Escribe el texto que quieres usar:\n${PREFIX}comprar ${item.id} <tu ${item.tipo === 'apodo' ? 'apodo' : 'título'}>`);
          break;
        }
        if (resto.length > 30) {
          await enviar(sock, remoteJid, '⚠️ Máximo 30 caracteres.');
          break;
        }
      }

      user.creditos -= item.precio;
      let detalle = '';

      if (item.tipo === 'escudo') {
        user.escudos = (user.escudos || 0) + 1;
        detalle = `Ahora tienes *${user.escudos}* escudo(s). Se consume cuando intenten expulsarte.`;
      } else if (item.tipo === 'apodo') {
        user.apodo = resto;
        detalle = `Tu apodo ahora es *${resto}*.`;
      } else if (item.tipo === 'titulo') {
        user.titulo = resto;
        detalle = `Tu título ahora es *${resto}*.`;
      } else {
        const expira = item.duracionDias ? Date.now() + item.duracionDias * 24 * 60 * 60 * 1000 : 0;
        user.items = user.items.filter((it) => it.tipo !== item.tipo);
        user.items.push({ tipo: item.tipo, expira });
        detalle = item.duracionDias
          ? `Activo durante ${item.duracionDias} días.`
          : '¡Activo para siempre!';
      }

      db.save();
      await enviar(sock, remoteJid, `🛒 *Compra exitosa:* ${item.nombre}\n${detalle}\n💰 Saldo: *${user.creditos}* créditos`);
      break;
    }

    // ---------- .img ----------
    case 'img': {
      let prompt = argsTexto;
      if (!prompt) {
        const citado = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
        prompt =
          citado?.conversation ||
          citado?.extendedTextMessage?.text ||
          citado?.imageMessage?.caption ||
          citado?.videoMessage?.caption ||
          '';
      }
      prompt = (prompt || '').trim();
      if (!prompt) {
        await enviar(sock, remoteJid, `🎨 Escribe una descripción o responde a un mensaje con ${PREFIX}img.\nEjemplo: ${PREFIX}img un gato astronauta en la luna`);
        break;
      }
      const aviso = await enviar(sock, remoteJid, `🎨 Generando imagen: “${U.cortar(prompt, 60)}”…\n⏳ Puede tardar 10–40 segundos.`);
      try {
        const buf = await generarImagen(prompt);
        await sock.sendMessage(remoteJid, {
          image: buf,
          caption: `🎨 *${config.botName}* generó esta imagen:\n“${U.cortar(prompt, 120)}”`,
        });
      } catch (e) {
        await enviar(sock, remoteJid, `❌ No pude generar la imagen: ${e.message}\nInténtalo de nuevo con otra descripción.`);
      }
      void aviso;
      break;
    }

    // ---------- .sticker ----------
    case 'sticker': {
      const avisoSticker = await enviar(sock, remoteJid, '⏳ Sticker: procesando…').catch(() => null);
      try {
        // Foto/video/sticker adjunto (caption .sticker) o respondido.
        // buscarMediaMensaje desenrolla mensajes efimeros / una sola vista.
        const encontrado = buscarMediaMensaje(msg);
        let bufferMedia = null;
        if (encontrado) {
          bufferMedia = await descargarMediaMensaje(encontrado.media, encontrado.tipo, sock, msg, encontrado);
        }

        if (!bufferMedia || bufferMedia.length === 0) {
          await enviar(sock, remoteJid, `🖼️ No encontré ninguna imagen/video/sticker.\n\nForma correcta: deja el dedo apretado sobre una foto o video → Responder → escribe *${PREFIX}sticker*`);
          break;
        }

        // Si venia de un VIDEO con sonido, el sticker suena igual que el video.
        // El audio se detecta ANTES de generar el sticker: si llevara sonido,
        // la animacion debe quedar dentro de los limites oficiales de
        // WhatsApp (<= 500 KB y <= 10 s) o WhatsApp descarta el audio.
        const esVideo = encontrado && encontrado.tipo === 'video';
        let audioSticker = null;
        if (esVideo) {
          audioSticker = await extraerAudioSticker(bufferMedia).catch(() => null);
        }
        const webp = await aSticker(bufferMedia, { conSonido: !!audioSticker });
        if (audioSticker) {
          await sock.sendMessage(remoteJid, { sticker: webp, sound: audioSticker });
          await enviar(sock, remoteJid, `🔊 Sticker con audio creado (con el sonido del video, máx. 10 s).\n_${CREDITO_FIJO}_`);
        } else {
          await sock.sendMessage(remoteJid, { sticker: webp });
        }
      } catch (e) {
        console.error('⚠️ Error en .sticker:', e.message);
        const esFalloDescarga = /Failed to fetch stream|descargar|download|404|410/i.test(e.message || '');
        if (esFalloDescarga) {
          await enviar(sock, remoteJid, '❌ No pude descargar la imagen/video desde los servidores de WhatsApp (el enlace temporal falló).\n\nInténtalo de nuevo respondiendo otra vez a la foto/video con *' + PREFIX + 'sticker*. Si sigue fallando, reenvía la foto al chat y responde a ese mensaje nuevo.');
        } else {
          await enviar(sock, remoteJid, `❌ Error al crear el sticker: ${e.message}\n\nEn Termux instala las herramientas:\npkg install ffmpeg imagemagick -y`);
        }
      }
      break;
    }

    // ---------- .play / .cancion ----------
    case 'play':
    case 'cancion':
    case 'música':
    case 'musica':
    case 'song': {
      const consulta = argsTexto.trim();
      if (!consulta) {
        await enviar(sock, remoteJid, `🎵 Escribe el nombre de la canción.\nEjemplo: ${PREFIX}play Bad Bunny Tití Me Preguntó`);
        break;
      }
      const avisoPlay = await enviar(sock, remoteJid, `🔎 Buscando: “${U.cortar(consulta, 60)}”…`);
      try {
        const cancion = await descargarCancion(consulta);
        const durTxt = cancion.duracionSeg ? ` ⏱️ ${Math.floor(cancion.duracionSeg / 60)}:${String(cancion.duracionSeg % 60).padStart(2, '0')}` : '';
        // Audio NORMAL guardable: MP3 + audio/mpeg + ptt:false explicito.
        // (Con Ogg Opus WhatsApp lo muestra como nota de voz aunque no
        // lleve ptt:true. Por eso la descarga ahora es MP3.)
        await sock.sendMessage(remoteJid, {
          audio: cancion.audio,
          mimetype: 'audio/mpeg',
          ptt: false,
          fileName: `${cancion.titulo || 'cancion'}.mp3`,
          caption: `🎵 ${cancion.titulo || ''}${cancion.autor ? ` — ${cancion.autor}` : ''}`,
        });
        await enviar(
          sock, remoteJid,
          `🎵 *${cancion.titulo}*${cancion.autor ? ` — ${cancion.autor}` : ''}${durTxt}${cancion.esPreview ? '\n\n_(Preview de 30 segundos — en tu teléfono con yt-dlp instalado se descarga la canción completa)_' : ''}\n_${config.creatorCredit || 'By Joji Fan x Friends'}_`
        );
      } catch (e) {
        console.error('⚠️ Error en .play:', e.message);
        await enviar(sock, remoteJid, `❌ No pude descargar la canción: ${e.message}\n\nSi en Termux falta la herramienta, instala:\npkg install python ffmpeg -y\npip install yt-dlp`);
      }
      void avisoPlay;
      break;
    }

    // ---------- .buscar ----------
    case 'buscar':
    case 'search': {
      const consultaB = argsTexto.trim();
      if (!consultaB) {
        await enviar(sock, remoteJid, `🔎 Escribe qué buscar.\nEjemplo: ${PREFIX}buscar Peso Pluma Ella Baila Sola`);
        break;
      }
      const avisoBuscar = await enviar(sock, remoteJid, `🔎 Buscando: “${U.cortar(consultaB, 60)}”…`);
      try {
        const info = await buscarCancion(consultaB);
        if (!info) {
          await enviar(sock, remoteJid, '❌ No encontré ninguna canción con ese nombre. Intenta con otro texto.');
          break;
        }
        const durTxt = info.duracionSeg ? `${Math.floor(info.duracionSeg / 60)}:${String(info.duracionSeg % 60).padStart(2, '0')}` : '—';
        await enviar(
          sock, remoteJid,
          `🎵 *${info.titulo}*\n👤 ${info.autor || '—'}\n⏱️ Duración: ${durTxt}\n🔗 ${info.url}\n\nPara descargarla envía: *${PREFIX}play ${U.cortar(info.titulo, 40)}*`
        );
      } catch (e) {
        await enviar(sock, remoteJid, `❌ Error al buscar: ${e.message}`);
      }
      void avisoBuscar;
      break;
    }


    // ---------- .infobot / .status / .report ----------
    case 'infobot':
    case 'info': {
      const upMin = Math.floor((Date.now() - mem.inicio) / 60000);
      await enviar(sock, remoteJid,
        `🤖 *${config.botName}*\n_${config.presentationText || ''}_\n\n👑 Dueño: *${config.ownerName}*\n⚡ Prefijos: ${PREFIXES.join(' ')}\n⏱️ Activo desde hace ${upMin} min.\n👥 Usuarios registrados: *${Object.keys(db.data.usuarios).length}*\n🏷️ Packs de stickers: *${Object.keys(db.data.packs).length}*\n\n_${config.creatorCredit || 'By Joji Fan x Friends'}_`);
      break;
    }
    case 'status': {
      const upMin2 = Math.floor((Date.now() - mem.inicio) / 60000);
      await enviar(sock, remoteJid, `🟢 *Estado del bot*\n⏱️ Tiempo activo: ${upMin2} min.\n💾 Base de datos: ${fmtNum(Object.keys(db.data.usuarios).length)} usuarios\n🔌 Sockets/sub-bots activos: *${mem.sockets ? Object.keys(mem.sockets).length : 0}*`);
      break;
    }
    case 'report':
    case 'reporte': {
      const motivoRep = argsTexto.trim();
      if (!motivoRep) { await enviar(sock, remoteJid, `⚠️ Escribe el motivo: ${PREFIX}report [texto]`); break; }
      await enviar(sock, remoteJid, `🚨 *Reporte enviado al dueño*\n👤 @${U.jidNumber(sender)}\n💬 ${U.cortar(motivoRep, 200)}\n\nGracias por avisar.`, { mentions: [sender] });
      break;
    }

    // ---------- ANIME (reacciones) ----------
    case 'hug': case 'kiss': case 'pat': case 'slap': case 'punch': case 'bite': case 'morder':
    case 'dance': case 'cry': case 'laugh': case 'angry': case 'sad': case 'triste':
    case 'happy': case 'feliz': case 'blush': case 'wave': case 'wink': case 'kill':
    case 'bully': case 'cuddle': case 'snuggle': case 'love': case 'amor': case 'shy':
    case 'timido': case 'sleep': case 'eat': case 'comer': case 'run': case 'correr':
    case 'scared': case 'bored': case 'aburrido': case 'clap': case 'coffee': case 'cafe':
    case 'sing': case 'tickle': case 'scream': case 'push': case 'jump': case 'stare':
    case 'comfort': case 'blowkiss': case 'kisscheek': case 'beso': case 'highfive':
    case 'handhold': case 'bonk': case 'lick': {
      const aliasMap = { morder: 'bite', triste: 'sad', feliz: 'happy', amor: 'love', timido: 'shy', comer: 'eat', correr: 'run', aburrido: 'bored', cafe: 'coffee', beso: 'kisscheek' };
      const accion = aliasMap[comando] || comando;
      const def = Anime.ACCIONES[accion];
      const targetA = objetivoDe(msg, texto);
      const nombreA = nombreVisible(user, msg.pushName || U.jidNumber(sender));
      const nombreB = targetA ? '@' + U.jidNumber(targetA) : 'a alguien';
      const frase = def ? def[1].replace('{a}', nombreA).replace('{b}', nombreB) : `✨ ${nombreA} hizo ${accion} con ${nombreB}`;
      const gif = def ? await Anime.gifDeAccion(accion).catch(() => null) : null;
      if (gif) {
        await sock.sendMessage(remoteJid, { video: gif, gifPlayback: true, caption: frase, mentions: targetA ? [targetA] : [] });
      } else {
        await enviar(sock, remoteJid, frase, targetA ? { mentions: [targetA] } : {});
      }
      break;
    }

    // ---------- DESCARGAS (media) ----------
    case 'tiktok': case 'tt': case 'facebook': case 'fb': case 'instagram': case 'ig':
    case 'reel': case 'mp4': case 'play2': case 'spotify': case 'sp': {
      const esAudio = ['play2', 'mp4'].includes(comando) ? comando === 'play2' : false;
      const esSpotify = comando === 'spotify' || comando === 'sp';
      let urlMedia = (args[0] || '').trim();
      if (!urlMedia) {
        const citadoTxt = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
        urlMedia = citadoTxt?.conversation || citadoTxt?.extendedTextMessage?.text || '';
      }
      if (!urlMedia || !/^https?:\/\//i.test(urlMedia)) {
        await enviar(sock, remoteJid, `⬇️ Pega el link del video.\nEjemplo: ${PREFIX}tiktok https://www.tiktok.com/@usuario/video/123\n${esSpotify ? 'En Spotify pega el link de la canción/track.' : ''}`);
        break;
      }
      const avisoDl = await enviar(sock, remoteJid, '⏳ Descargando… puede tardar un poco.');
      try {
        const { buffer, ext } = await Descargas.descargarMedia(urlMedia, esAudio ? 'audio' : 'video');
        if (esAudio) {
          // Audio NORMAL guardable: MP3 + audio/mpeg + ptt:false (no nota de voz).
          await sock.sendMessage(remoteJid, { audio: buffer, mimetype: 'audio/mpeg', ptt: false, fileName: `audio.${ext || 'mp3'}` });
        } else {
          await sock.sendMessage(remoteJid, { video: buffer, caption: `⬇️ Aquí está tu video\n_${config.creatorCredit || 'By Joji Fan x Friends'}_` });
        }
      } catch (e) {
        await enviar(sock, remoteJid, `❌ No pude descargar eso: ${e.message}\n\nSi en Termux falta la herramienta:\npkg install python ffmpeg -y\npip install yt-dlp`);
      }
      void avisoDl;
      break;
    }
    case 'mp3': {
      let urlMp3 = (args[0] || '').trim();
      if (!urlMp3 || !/^https?:\/\//i.test(urlMp3)) {
        await enviar(sock, remoteJid, `🎵 Pega el link (YouTube/Spotify/etc.).\nEjemplo: ${PREFIX}mp3 https://www.youtube.com/watch?v=...`);
        break;
      }
      const avisoMp3 = await enviar(sock, remoteJid, '⏳ Descargando audio…');
      try {
        const { buffer, ext } = await Descargas.descargarMedia(urlMp3, 'audio');
        await sock.sendMessage(remoteJid, { audio: buffer, mimetype: 'audio/mpeg', ptt: false, fileName: `cancion.${ext || 'mp3'}` });
      } catch (e) {
        await enviar(sock, remoteJid, `❌ No pude descargar el audio: ${e.message}`);
      }
      void avisoMp3;
      break;
    }

    // ---------- ECONOMÍA ----------
    case 'balance': case 'bal': case 'creditos2': {
      const quien = objetivoDe(msg, texto) || sender;
      const uB = db.getUser(quien, config.startingCredits);
      const bB = db.getBanco(quien);
      await enviar(sock, remoteJid, `💰 *Balance de @${U.jidNumber(quien)}*\n💵 Efectivo: *${fmtNum(uB.creditos)}*\n🏦 Banco: *${fmtNum(bB.deposito)}*\n💎 Total: *${fmtNum(uB.creditos + bB.deposito)}* créditos`, { mentions: [quien] });
      break;
    }
    case 'work': case 'w': case 'trabajar': {
      const bW = db.getBanco(sender);
      const restaW = cooldownRestante(bW.ultimaRecompensa, 60);
      if (restaW > 0) { await enviar(sock, remoteJid, `💼 Descansa un poco. Vuelve a trabajar en *${fmtDur(restaW)}*.`); break; }
      const trabajos = ['repartiste pizzas 🍕', 'limpiaste casas 🧹', 'vendiste limonada 🍋', 'paseaste perros 🐶', 'arreglaste celulares 📱', 'fuiste mesero/a 🍽️'];
      const pagoW = 30 + Math.floor(Math.random() * 70);
      bW.ultimaRecompensa = Date.now();
      user.creditos += pagoW;
      db.saveNow();
      await enviar(sock, remoteJid, `💼 Trabajaste: ${trabajos[Math.floor(Math.random() * trabajos.length)]}\n💰 Ganaste *+${pagoW}* créditos. Saldo: *${fmtNum(user.creditos)}*`);
      break;
    }
    case 'steal': case 'rob': case 'robar': {
      const targetR = objetivoDe(msg, texto);
      if (!targetR || U.sameUser(targetR, sender)) { await enviar(sock, remoteJid, `🥷 Menciona a quién robar: ${PREFIX}steal @usuario`); break; }
      const bR = db.getBanco(sender);
      const restaR = cooldownRestante(bR.ultimoDelito, 120);
      if (restaR > 0) { await enviar(sock, remoteJid, `🥷 Estás escondido. Puedes robar de nuevo en *${fmtDur(restaR)}*.`); break; }
      const victima = db.getUser(targetR, config.startingCredits);
      bR.ultimoDelito = Date.now();
      if (victima.creditos < 20 || Math.random() < 0.35) {
        const multa = Math.min(30, user.creditos);
        user.creditos -= multa;
        db.saveNow();
        await enviar(sock, remoteJid, `🚨 ¡Te atraparon robando a @${U.jidNumber(targetR)}! Pagaste *-${multa}* de multa.`, { mentions: [targetR] });
      } else {
        const montoR = Math.max(10, Math.floor(victima.creditos * (0.1 + Math.random() * 0.2)));
        victima.creditos -= montoR;
        user.creditos += montoR;
        db.saveNow();
        await enviar(sock, remoteJid, `🥷 ¡Robo exitoso! Le quitaste *${fmtNum(montoR)}* créditos a @${U.jidNumber(targetR)}.`, { mentions: [targetR] });
      }
      break;
    }
    case 'slot': {
      const ahoraS = Date.now();
      const restaS = cooldownRestante(user.ultimaRuleta || 0, 10);
      if (restaS > 0) { await enviar(sock, remoteJid, `🎰 Espera *${fmtDur(restaS)}* para jugar de nuevo.`); break; }
      let apuestaS = parseInt((args[0] || '').replace(/\D/g, ''), 10) || 10;
      apuestaS = Math.max(5, Math.min(500, apuestaS));
      if (user.creditos < apuestaS) { await enviar(sock, remoteJid, `💸 Créditos insuficientes (apuesta: ${apuestaS}).`); break; }
      const simbolos = ['🍒', '🍋', '🍊', '🍇', '🔔', '💎', '⭐'];
      const filaS = [0, 1, 2].map(() => simbolos[Math.floor(Math.random() * simbolos.length)]);
      user.ultimaRuleta = ahoraS;
      let cambioS = -apuestaS;
      let resultadoS = 'Sin suerte.';
      if (filaS[0] === filaS[1] && filaS[1] === filaS[2]) {
        const multS = filaS[0] === '⭐' ? 10 : filaS[0] === '💎' ? 5 : 3;
        cambioS = apuestaS * multS - apuestaS;
        resultadoS = `¡TRIPLE! ${filaS[0]} x${multS}`;
      } else if (filaS[0] === filaS[1] || filaS[1] === filaS[2] || filaS[0] === filaS[2]) {
        cambioS = Math.floor(apuestaS * 0.5);
        resultadoS = '¡Pareja! Recuperas la mitad.';
      }
      user.creditos += cambioS;
      if (user.creditos < 0) user.creditos = 0;
      db.saveNow();
      await enviar(sock, remoteJid, `🎰 *SLOT*\n[ ${filaS.join(' | ')} ]\n${resultadoS}\n${cambioS >= 0 ? '🎉 +' : '💸 '}${cambioS} créditos · Saldo: *${fmtNum(user.creditos)}*`);
      break;
    }
    case 'coinflip': case 'cf': {
      let apuestaC = parseInt((args[0] || '').replace(/\D/g, ''), 10) || 10;
      apuestaC = Math.max(5, Math.min(500, apuestaC));
      if (user.creditos < apuestaC) { await enviar(sock, remoteJid, '💸 Créditos insuficientes.'); break; }
      const eleccionC = (args[1] || '').toLowerCase();
      const lado = Math.random() < 0.5 ? 'cara' : 'cruz';
      const ganoC = !eleccionC || eleccionC === lado;
      user.creditos += ganoC ? apuestaC : -apuestaC;
      if (user.creditos < 0) user.creditos = 0;
      db.saveNow();
      await enviar(sock, remoteJid, `🪙 Cayó *${lado}*. ${ganoC ? `🎉 ¡Ganaste +${apuestaC}!` : `💸 Perdiste -${apuestaC}.`} Saldo: *${fmtNum(user.creditos)}*`);
      break;
    }
    case 'ppt': {
      const opcionesP = ['piedra', 'papel', 'tijera'];
      const miaP = (args[0] || '').toLowerCase();
      if (!opcionesP.includes(miaP)) { await enviar(sock, remoteJid, `✊✋✌️ Elige: ${PREFIX}ppt piedra|papel|tijera`); break; }
      const suyaP = opcionesP[Math.floor(Math.random() * 3)];
      let ganaP = 20;
      let resP = '🤝 ¡Empate! +0';
      if ((miaP === 'piedra' && suyaP === 'tijera') || (miaP === 'papel' && suyaP === 'piedra') || (miaP === 'tijera' && suyaP === 'papel')) resP = `🎉 ¡Ganaste +${ganaP}!`;
      else if (miaP !== suyaP) { ganaP = -10; resP = `💸 Perdiste -10.`; }
      else ganaP = 0;
      user.creditos = Math.max(0, user.creditos + ganaP);
      db.saveNow();
      await enviar(sock, remoteJid, `✊✋✌️ Tú: *${miaP}* vs Bot: *${suyaP}*\n${resP} Saldo: *${fmtNum(user.creditos)}*`);
      break;
    }
    case 'fish': case 'pescar': {
      const bF = db.getBanco(sender);
      const restaF = cooldownRestante(bF.ultimoPesca, 45);
      if (restaF > 0) { await enviar(sock, remoteJid, `🎣 Espera *${fmtDur(restaF)}* para pescar de nuevo.`); break; }
      const peces = ['🐟 una sardina', '🐠 un pez payaso', '🦈 ¡un tiburón!', '🐙 un pulpo', '🦞 una langosta', '👢 ¡una bota vieja!'];
      const pagoF = 15 + Math.floor(Math.random() * 85);
      bF.ultimoPesca = Date.now();
      user.creditos += pagoF;
      db.saveNow();
      await enviar(sock, remoteJid, `🎣 Pescaste ${peces[Math.floor(Math.random() * peces.length)]}.\n💰 Vendiste la pesca por *+${pagoF}* créditos.`);
      break;
    }
    case 'hunt': case 'cazar': {
      const bH = db.getBanco(sender);
      const restaH = cooldownRestante(bH.ultimoPesca, 60);
      if (restaH > 0) { await enviar(sock, remoteJid, `🏹 Espera *${fmtDur(restaH)}* para cazar de nuevo.`); break; }
      const presas = ['🐇 un conejo', '🦌 un venado', '🐗 un jabalí', '🦊 un zorro', '🐻 ¡un oso!'];
      const pagoH = 20 + Math.floor(Math.random() * 90);
      bH.ultimoPesca = Date.now();
      user.creditos += pagoH;
      db.saveNow();
      await enviar(sock, remoteJid, `🏹 Cazaste ${presas[Math.floor(Math.random() * presas.length)]}.\n💰 *+${pagoH}* créditos.`);
      break;
    }
    case 'mine': case 'minar': {
      const bM = db.getBanco(sender);
      const restaM = cooldownRestante(bM.ultimoMinado, 60);
      if (restaM > 0) { await enviar(sock, remoteJid, `⛏️ La mina está ocupada. Vuelve en *${fmtDur(restaM)}*.`); break; }
      const materiales = ['🪨 carbón', '🪙 cobre', '🥈 plata', '🥇 oro', '💎 ¡un diamante!'];
      const pagoM = 25 + Math.floor(Math.random() * 100);
      bM.ultimoMinado = Date.now();
      user.creditos += pagoM;
      db.saveNow();
      await enviar(sock, remoteJid, `⛏️ Minaste ${materiales[Math.floor(Math.random() * materiales.length)]}.\n💰 *+${pagoM}* créditos.`);
      break;
    }
    case 'crime': case 'delito': {
      const bC = db.getBanco(sender);
      const restaC = cooldownRestante(bC.ultimoDelito, 90);
      if (restaC > 0) { await enviar(sock, remoteJid, `🚔 La policía te está buscando. Espera *${fmtDur(restaC)}*.`); break; }
      bC.ultimoDelito = Date.now();
      if (Math.random() < 0.4) {
        const multaC = Math.min(40, user.creditos);
        user.creditos -= multaC;
        db.saveNow();
        await enviar(sock, remoteJid, `🚨 ¡Te atraparon! Multa de *-${multaC}* créditos.`);
      } else {
        const botinC = 40 + Math.floor(Math.random() * 110);
        user.creditos += botinC;
        db.saveNow();
        await enviar(sock, remoteJid, `🕶️ ¡Delito perfecto! Botín: *+${botinC}* créditos.`);
      }
      break;
    }
    case 'pay': case 'givecoins': case 'pagar': {
      const targetP = objetivoDe(msg, texto);
      const montoP = parseInt((args.join(' ').match(/\d+/) || ['0'])[0], 10);
      if (!targetP || !montoP) { await enviar(sock, remoteJid, `💸 Uso: ${PREFIX}pay @usuario [cantidad]`); break; }
      if (U.sameUser(targetP, sender)) { await enviar(sock, remoteJid, '💸 No puedes pagarte a ti mismo.'); break; }
      if (user.creditos < montoP) { await enviar(sock, remoteJid, '💸 Créditos insuficientes.'); break; }
      const destinoP = db.getUser(targetP, config.startingCredits);
      user.creditos -= montoP;
      destinoP.creditos += montoP;
      db.saveNow();
      await enviar(sock, remoteJid, `💸 @${U.jidNumber(sender)} pagó *${fmtNum(montoP)}* créditos a @${U.jidNumber(targetP)}.`, { mentions: [sender, targetP] });
      break;
    }
    case 'deposit': case 'dep': {
      const montoD = parseInt((args[0] || '').replace(/\D/g, ''), 10) || user.creditos;
      const montoOk = Math.max(0, Math.min(user.creditos, montoD));
      if (!montoOk) { await enviar(sock, remoteJid, '🏦 No tienes créditos para depositar.'); break; }
      user.creditos -= montoOk;
      db.getBanco(sender).deposito += montoOk;
      db.saveNow();
      await enviar(sock, remoteJid, `🏦 Depositaste *${fmtNum(montoOk)}*. Banco: *${fmtNum(db.getBanco(sender).deposito)}*`);
      break;
    }
    case 'withdraw': case 'retirar': {
      const bW2 = db.getBanco(sender);
      const montoW = parseInt((args[0] || '').replace(/\D/g, ''), 10) || bW2.deposito;
      const montoOkW = Math.max(0, Math.min(bW2.deposito, montoW));
      if (!montoOkW) { await enviar(sock, remoteJid, '🏦 Tu banco está vacío.'); break; }
      bW2.deposito -= montoOkW;
      user.creditos += montoOkW;
      db.saveNow();
      await enviar(sock, remoteJid, `🏦 Retiraste *${fmtNum(montoOkW)}*. Efectivo: *${fmtNum(user.creditos)}*`);
      break;
    }
    case 'baltop': case 'economyboard': {
      const ranking = Object.entries(db.data.usuarios)
        .map(([jid, u]) => ({ jid, total: u.creditos + (db.data.banco[jid]?.deposito || 0) }))
        .sort((a, b) => b.total - a.total).slice(0, 10);
      if (!ranking.length) { await enviar(sock, remoteJid, '🏆 Aún no hay nadie en el ranking.'); break; }
      const lineasB = ['*🏆 TOP DE CRÉDITOS*', ''];
      ranking.forEach((r, i) => lineasB.push(`${i + 1}. @${U.jidNumber(r.jid)} — ${fmtNum(r.total)}`));
      await enviar(sock, remoteJid, lineasB.join('\n'), { mentions: ranking.map((r) => r.jid) });
      break;
    }
    case 'cooldowns': {
      const bCd = db.getBanco(sender);
      await enviar(sock, remoteJid,
        `⏳ *Tus tiempos de espera*\n💼 Trabajo: ${fmtDur(cooldownRestante(bCd.ultimaRecompensa, 60))}\n🎣 Pesca: ${fmtDur(cooldownRestante(bCd.ultimoPesca, 45))}\n🏹 Caza: ${fmtDur(cooldownRestante(bCd.ultimoPesca, 60))}\n⛏️ Mina: ${fmtDur(cooldownRestante(bCd.ultimoMinado, 60))}\n🥷 Robo/delito: ${fmtDur(cooldownRestante(bCd.ultimoDelito, 120))}\n🎰 Ruleta: ${fmtDur(cooldownRestante(user.ultimaRuleta, config.rouletteCooldownSec || 30))}\n📅 Diario: ${fmtDur(cooldownRestante(user.ultimoDiario, 86400))}`);
      break;
    }
    case 'math': case 'matematicas': {
      const aM = 2 + Math.floor(Math.random() * 20);
      const bM = 2 + Math.floor(Math.random() * 20);
      const ops = ['+', '-', '×'];
      const opM = ops[Math.floor(Math.random() * ops.length)];
      const respM = opM === '+' ? aM + bM : opM === '-' ? aM - bM : aM * bM;
      mem.respuestaMath = { respuesta: respM, expira: Date.now() + 30000, grupo: remoteJid };
      await enviar(sock, remoteJid, `🧮 Resuelve rápido (tienes 30s y ganas +25):\n*${aM} ${opM} ${bM} = ?*`);
      break;
    }

    // ---------- GACHA ----------
    case 'roll': case 'rw': case 'rollwaifu': {
      const gR = db.getGacha(sender);
      const restaGR = cooldownRestante(gR.cooldown, 60);
      if (restaGR > 0) { await enviar(sock, remoteJid, `🎴 Espera *${fmtDur(restaGR)}* para otro roll.`); break; }
      if (user.creditos < 50) { await enviar(sock, remoteJid, '💸 Necesitas 50 créditos por roll. Gana con .diario o .work.'); break; }
      user.creditos -= 50;
      gR.cooldown = Date.now();
      const pers = Gacha.rollPersonaje();
      if (!gR.waifus[pers.nombre]) gR.waifus[pers.nombre] = { cantidad: 0, valor: pers.valor, rareza: pers.rareza };
      gR.waifus[pers.nombre].cantidad += 1;
      db.saveNow();
      const imgW = await Gacha.imagenWaifu(pers.prompt).catch(() => null);
      const captionW = `🎴 *¡Nuevo personaje!*\n\n✨ *${pers.nombre}*\n${Gacha.EMOJI_RAREZA[pers.rareza]}\n💎 Valor: ${fmtNum(pers.valor)} créditos\n🎁 Ya tienes x${gR.waifus[pers.nombre].cantidad}\n\nUsa ${PREFIX}claim para reclamarlo a tu harem.`;
      if (imgW) await sock.sendMessage(remoteJid, { image: imgW, caption: captionW });
      else await enviar(sock, remoteJid, captionW);
      break;
    }
    case 'claim': case 'c': {
      const gC = db.getGacha(sender);
      const nombresC = Object.keys(gC.waifus).filter((n) => gC.waifus[n].cantidad > 0);
      if (!nombresC.length) { await enviar(sock, remoteJid, `🎴 No tienes personajes. Haz ${PREFIX}roll primero.`); break; }
      const buscadoC = argsTexto.trim().toLowerCase();
      const elegidoC = buscadoC ? nombresC.find((n) => n.toLowerCase().includes(buscadoC)) : nombresC[0];
      if (!elegidoC) { await enviar(sock, remoteJid, `🎴 No tienes a “${argsTexto}”. Tu harem: ${nombresC.join(', ')}`); break; }
      gC.waifus[elegidoC].cantidad -= 1;
      if (gC.waifus[elegidoC].cantidad <= 0) delete gC.waifus[elegidoC];
      const perfilC = db.getPerfil(sender);
      perfilC.descripcion = (perfilC.descripcion ? perfilC.descripcion + ' · ' : '') + '❤️ ' + elegidoC;
      db.saveNow();
      await enviar(sock, remoteJid, `💖 ¡Reclamaste a *${elegidoC}* para tu harem!`);
      break;
    }
    case 'harem': case 'miswaifus': {
      const quienH = objetivoDe(msg, texto) || sender;
      const gH = db.getGacha(quienH);
      const listaH = Object.entries(gH.waifus || {}).filter(([, v]) => v.cantidad > 0);
      if (!listaH.length) { await enviar(sock, remoteJid, `🎴 @${U.jidNumber(quienH)} aún no tiene waifus. Que haga ${PREFIX}roll.`, { mentions: [quienH] }); break; }
      const lineasH = [`*🎴 HAREM de @${U.jidNumber(quienH)}*`, ''];
      let totalH = 0;
      listaH.forEach(([nombre, v], i) => { lineasH.push(`${i + 1}. *${nombre}* x${v.cantidad} — ${Gacha.EMOJI_RAREZA[v.rareza] || v.rareza}`); totalH += v.valor * v.cantidad; });
      lineasH.push('', `💎 Valor total: *${fmtNum(totalH)}* créditos`);
      await enviar(sock, remoteJid, lineasH.join('\n'), { mentions: [quienH] });
      break;
    }
    case 'sell': case 'vender': {
      const gS = db.getGacha(sender);
      const buscadoS = argsTexto.trim().toLowerCase();
      const nombreS = Object.keys(gS.waifus).find((n) => n.toLowerCase().includes(buscadoS) && gS.waifus[n].cantidad > 0);
      if (!nombreS) { await enviar(sock, remoteJid, `💸 Escribe el nombre exacto: ${PREFIX}sell [nombre]`); break; }
      const valorS = gS.waifus[nombreS].valor;
      gS.waifus[nombreS].cantidad -= 1;
      if (gS.waifus[nombreS].cantidad <= 0) delete gS.waifus[nombreS];
      user.creditos += valorS;
      db.saveNow();
      await enviar(sock, remoteJid, `💸 Vendiste a *${nombreS}* por *+${fmtNum(valorS)}* créditos.`);
      break;
    }
    case 'trade': case 'cambiar': {
      const targetT = objetivoDe(msg, texto);
      if (!targetT) { await enviar(sock, remoteJid, `🔄 Menciona a quién cambiar: ${PREFIX}trade @usuario [nombre]`); break; }
      const gT = db.getGacha(sender);
      const buscadoT = argsTexto.replace(/@\d+/g, '').trim().toLowerCase();
      const nombreT = Object.keys(gT.waifus).find((n) => n.toLowerCase().includes(buscadoT) && gT.waifus[n].cantidad > 0);
      if (!nombreT) { await enviar(sock, remoteJid, '🔄 Escribe un personaje que tengas: .trade @usuario [nombre]'); break; }
      const gT2 = db.getGacha(targetT);
      const suyoT = Object.keys(gT2.waifus).filter((n) => gT2.waifus[n].cantidad > 0)[0];
      if (!suyoT) { await enviar(sock, remoteJid, '🔄 Esa persona no tiene waifus para intercambiar.'); break; }
      gT.waifus[nombreT].cantidad -= 1;
      if (gT.waifus[nombreT].cantidad <= 0) delete gT.waifus[nombreT];
      if (!gT.waifus[suyoT]) gT.waifus[suyoT] = { cantidad: 0, valor: gT2.waifus[suyoT].valor, rareza: gT2.waifus[suyoT].rareza };
      gT.waifus[suyoT].cantidad += 1;
      gT2.waifus[suyoT].cantidad -= 1;
      if (gT2.waifus[suyoT].cantidad <= 0) delete gT2.waifus[suyoT];
      if (!gT2.waifus[nombreT]) gT2.waifus[nombreT] = { cantidad: 0, valor: 0, rareza: 'comun' };
      gT2.waifus[nombreT].cantidad += 1;
      db.saveNow();
      await enviar(sock, remoteJid, `🔄 ¡Intercambio hecho! @${U.jidNumber(sender)} dio *${nombreT}* y recibió *${suyoT}*.`, { mentions: [sender, targetT] });
      break;
    }
    case 'buychar': case 'buyc': case 'tiendawaifus': case 'wshop': {
      await enviar(sock, remoteJid, `🎴 *Tienda de waifus*\nLa forma de conseguir personajes es con ${PREFIX}roll (50 créditos).\nTambién puedes vender los tuyos con ${PREFIX}sell y ver tu colección con ${PREFIX}harem.`);
      break;
    }
    case 'givechar': case 'regalar': {
      const targetG = objetivoDe(msg, texto);
      const buscadoG = argsTexto.replace(/@\d+/g, '').trim().toLowerCase();
      const gG = db.getGacha(sender);
      const nombreG = Object.keys(gG.waifus).find((n) => n.toLowerCase().includes(buscadoG) && gG.waifus[n].cantidad > 0);
      if (!targetG || !nombreG) { await enviar(sock, remoteJid, `🎁 Uso: ${PREFIX}givechar @usuario [nombre]`); break; }
      gG.waifus[nombreG].cantidad -= 1;
      const valorG = gG.waifus[nombreG].valor;
      const rarezaG = gG.waifus[nombreG].rareza;
      if (gG.waifus[nombreG].cantidad <= 0) delete gG.waifus[nombreG];
      const gG2 = db.getGacha(targetG);
      if (!gG2.waifus[nombreG]) gG2.waifus[nombreG] = { cantidad: 0, valor: valorG, rareza: rarezaG };
      gG2.waifus[nombreG].cantidad += 1;
      db.saveNow();
      await enviar(sock, remoteJid, `🎁 @${U.jidNumber(sender)} regaló a *${nombreG}* a @${U.jidNumber(targetG)}.`, { mentions: [sender, targetG] });
      break;
    }
    case 'winfo': case 'charinfo': case 'ginfo': {
      const buscadoI = argsTexto.trim().toLowerCase();
      const persI = Gacha.PERSONAJES.find((x) => x.nombre.toLowerCase().includes(buscadoI));
      if (!persI) { await enviar(sock, remoteJid, `🎴 Escribe un personaje: ${PREFIX}winfo [nombre]\nEjemplos: Arima Kishou, Gojo, Nezuko, Goku…`); break; }
      const imgI = await Gacha.imagenWaifu(persI.prompt).catch(() => null);
      const capI = `🎴 *${persI.nombre}*\n${Gacha.EMOJI_RAREZA[persI.rareza]}\n💎 Valor: ${fmtNum(persI.valor)} créditos\nConsíguelo con ${PREFIX}roll`;
      if (imgI) await sock.sendMessage(remoteJid, { image: imgI, caption: capI });
      else await enviar(sock, remoteJid, capI);
      break;
    }
    case 'wimage': case 'charimage': {
      const buscadoIm = argsTexto.trim() || 'anime girl';
      const avisoIm = await enviar(sock, remoteJid, `🎴 Buscando imagen de “${U.cortar(buscadoIm, 40)}”…`);
      const imgIm = await Gacha.imagenWaifu(buscadoIm + ' anime').catch(() => null);
      if (imgIm) await sock.sendMessage(remoteJid, { image: imgIm, caption: `🎴 ${buscadoIm}` });
      else await enviar(sock, remoteJid, '❌ No pude conseguir esa imagen ahora.');
      void avisoIm;
      break;
    }
    case 'waifusboard': case 'topwaifus': {
      const rankingW = Object.entries(db.data.gacha)
        .map(([jid, g]) => {
          let total = 0; let cant = 0;
          for (const v of Object.values(g.waifus || {})) { total += v.valor * v.cantidad; cant += v.cantidad; }
          return { jid, total, cant };
        })
        .filter((r) => r.cant > 0).sort((a, b) => b.total - a.total).slice(0, 10);
      if (!rankingW.length) { await enviar(sock, remoteJid, '🏆 Nadie tiene waifus aún. ¡Sé el primero con .roll!'); break; }
      const lineasW = ['*🏆 TOP HAREM*', ''];
      rankingW.forEach((r, i) => lineasW.push(`${i + 1}. @${U.jidNumber(r.jid)} — ${r.cant} waifus · ${fmtNum(r.total)} 💎`));
      await enviar(sock, remoteJid, lineasW.join('\n'), { mentions: rankingW.map((r) => r.jid) });
      break;
    }
    case 'vote': case 'votar': {
      if (await soloGrupo()) break;
      const temaV = argsTexto.trim();
      if (!temaV) { await enviar(sock, remoteJid, `🗳️ Escribe el tema: ${PREFIX}vote ¿Jugamos fútbol hoy?`); break; }
      const votosV = db.getVotosGrupo(remoteJid);
      const idV = Date.now().toString(36);
      votosV[idV] = { autor: temaV, si: [], no: [], expira: Date.now() + 120000 };
      db.saveNow();
      await enviar(sock, remoteJid, `🗳️ *VOTACIÓN* (2 minutos)\n*${temaV}*\n\nResponde *sí* o *no* en el grupo.`);
      break;
    }

    // ---------- GRUPO extendido ----------
    case 'bot': {
      await enviar(sock, remoteJid, `🤖 Soy *${config.botName}*\n_${config.presentationText || ''}_\n\nEscribe *${PREFIX}menu* para ver mis comandos.\n_${config.creatorCredit || 'By Joji Fan x Friends'}_`);
      break;
    }
    case 'promote': case 'demote': {
      if (await soloAdmin()) break;
      const targetPr = objetivoDe(msg, texto);
      if (!targetPr) { await enviar(sock, remoteJid, `⚠️ Menciona a un usuario: ${PREFIX}${comando} @usuario`); break; }
      try {
        await sock.groupParticipantsUpdate(remoteJid, [targetPr], comando === 'promote' ? 'promote' : 'demote');
        await enviar(sock, remoteJid, comando === 'promote' ? `⬆️ @${U.jidNumber(targetPr)} ahora es *admin* del grupo.` : `⬇️ @${U.jidNumber(targetPr)} ya no es admin.`, { mentions: [targetPr] });
      } catch (_) {
        await enviar(sock, remoteJid, '❌ No pude cambiar el rol. Revisa que el bot sea admin.');
      }
      break;
    }
    case 'warn': {
      if (await soloAdmin()) break;
      const targetWn = objetivoDe(msg, texto);
      if (!targetWn) { await enviar(sock, remoteJid, `⚠️ Menciona a un usuario: ${PREFIX}warn @usuario [motivo]`); break; }
      const listaWn = db.getWarns(remoteJid, targetWn);
      listaWn.push(Date.now());
      db.saveNow();
      const motivoWn = argsTexto.replace(/@\d+/g, '').trim();
      await enviar(sock, remoteJid, `⚠️ @${U.jidNumber(targetWn)} recibió una *advertencia* (${listaWn.length}/3)${motivoWn ? `: ${motivoWn}` : ''}\nAl llegar a 3 advertencias será expulsado.`, { mentions: [targetWn] });
      if (listaWn.length >= 3 && !esAdminDelGrupo(participantes, targetWn) && !esDuenio(targetWn, sock)) {
        try { await sock.groupParticipantsUpdate(remoteJid, [targetWn], 'remove'); } catch (_) {}
        db.data.advertencias[remoteJid][targetWn] = [];
        db.saveNow();
      }
      break;
    }
    case 'warns': {
      if (await soloGrupo()) break;
      const targetWs = objetivoDe(msg, texto) || sender;
      const listaWs = db.getWarns(remoteJid, targetWs);
      await enviar(sock, remoteJid, `⚠️ @${U.jidNumber(targetWs)} tiene *${listaWs.length}* advertencia(s) en este grupo.`, { mentions: [targetWs] });
      break;
    }
    case 'delwarn': {
      if (await soloAdmin()) break;
      const targetDw = objetivoDe(msg, texto);
      if (!targetDw) { await enviar(sock, remoteJid, `⚠️ Menciona a un usuario: ${PREFIX}delwarn @usuario`); break; }
      db.data.advertencias[remoteJid] = db.data.advertencias[remoteJid] || {};
      db.data.advertencias[remoteJid][targetDw] = [];
      db.saveNow();
      await enviar(sock, remoteJid, `✅ Advertencias de @${U.jidNumber(targetDw)} borradas.`, { mentions: [targetDw] });
      break;
    }
    case 'mutelist': {
      if (await soloGrupo()) break;
      const muts = Object.keys(grupo.mutes || {});
      if (!muts.length) { await enviar(sock, remoteJid, '🔇 Nadie está silenciado ahora mismo.'); break; }
      await enviar(sock, remoteJid, `🔇 *Silenciados (${muts.length}):*\n` + muts.map((m) => '• @' + U.jidNumber(m)).join('\n'), { mentions: muts });
      break;
    }
    case 'tag': {
      if (await soloGrupo()) break;
      await enviar(sock, remoteJid, argsTexto.trim() ? `🏷️ ${argsTexto.trim()}` : '🏷️ Etiqueta', { mentions: participantes.map((x) => U.normJid(x.id)) });
      break;
    }
    case 'hidetag': {
      if (await soloAdmin()) break;
      const textoH = argsTexto.trim();
      if (!textoH) { await enviar(sock, remoteJid, `👻 Escribe el mensaje oculto: ${PREFIX}hidetag [texto]`); break; }
      await enviar(sock, remoteJid, textoH, { mentions: participantes.map((x) => U.normJid(x.id)) });
      break;
    }
    case 'groupinfo': case 'gp': {
      if (await soloGrupo()) break;
      const adminsG = participantes.filter((x) => x.admin).length;
      await enviar(sock, remoteJid, `*👥 Información del grupo*\n\n📛 *${meta?.subject || '—'}*\n👨‍👩‍👧‍👦 Miembros: *${participantes.length}*\n🛡️ Admins: *${adminsG}*\n🔗 Anti-links: *${grupo.antilink ? 'ACTIVADO' : 'desactivado'}*\n👋 Bienvenida: *${grupo.bienvenida ? 'activada' : 'desactivada'}*\n👋 Despedida: *${grupo.despedida ? 'activada' : 'desactivada'}*\n🎴 Gacha en grupo: *${grupo.gachaOn ? 'activado' : 'desactivado'}*\n💰 Economía en grupo: *${grupo.economiaOn ? 'activada' : 'desactivada'}*`);
      break;
    }
    case 'topmensajes': case 'topcount': {
      if (await soloGrupo()) break;
      const topM = Object.entries(grupo.actividad || {}).map(([jid, a]) => ({ jid, n: a.n })).sort((a, b) => b.n - a.n).slice(0, 10);
      if (!topM.length) { await enviar(sock, remoteJid, '📊 Aún sin actividad registrada.'); break; }
      const lineasTM = ['*🏆 TOP MENSAJES*', ''];
      topM.forEach((e, i) => lineasTM.push(`${i + 1}. @${U.jidNumber(e.jid)} — ${fmtNum(e.n)} mensajes`));
      await enviar(sock, remoteJid, lineasTM.join('\n'), { mentions: topM.map((e) => e.jid) });
      break;
    }
    case 'clear': case 'limpiar': {
      if (await soloAdmin()) break;
      try {
        const mensajesGrupo = await sock.fetchMessagesFromChat(remoteJid, 50).catch(() => []);
        let borrados = 0;
        for (const m of mensajesGrupo) {
          if (m.key && m.key.fromMe) { try { await sock.sendMessage(remoteJid, { delete: m.key }); borrados++; } catch (_) {} }
        }
        await enviar(sock, remoteJid, `🧹 Limpieza lista: borré *${borrados}* mensajes del bot. (WhatsApp solo permite borrar los propios sin ser admin total)`);
      } catch (_) {
        await enviar(sock, remoteJid, '❌ No pude limpiar el chat en este momento.');
      }
      break;
    }
    case 'welcome': case 'bienvenidas': case 'goodbye': case 'despedidas': {
      if (await soloAdmin()) break;
      const esBien = comando === 'welcome' || comando === 'bienvenidas';
      const valorB = (args[0] || '').toLowerCase();
      if (valorB === 'on' || valorB === 'activar') { grupo[esBien ? 'bienvenida' : 'despedida'] = true; db.saveNow(); await enviar(sock, remoteJid, `👋 ${esBien ? 'Bienvenidas' : 'Despedidas'} *activadas*.`); }
      else if (valorB === 'off' || valorB === 'desactivar') { grupo[esBien ? 'bienvenida' : 'despedida'] = false; db.saveNow(); await enviar(sock, remoteJid, `👋 ${esBien ? 'Bienvenidas' : 'Despedidas'} *desactivadas*.`); }
      else await enviar(sock, remoteJid, `👋 ${esBien ? 'Bienvenidas' : 'Despedidas'} en este grupo: *${grupo[esBien ? 'bienvenida' : 'despedida'] ? 'ACTIVADAS' : 'desactivadas'}*\nCambia con: ${PREFIX}${comando} on | off`);
      break;
    }
    case 'adminonly': case 'onlyadmin': {
      if (await soloAdmin()) break;
      const valorA = (args[0] || '').toLowerCase();
      if (valorA === 'on' || valorA === 'activar') { grupo.adminOnly = true; db.saveNow(); await enviar(sock, remoteJid, '🔒 Modo solo-admin *ACTIVADO*: solo los admins podrán usar comandos en este grupo (excepto .ping y .menu).'); }
      else if (valorA === 'off' || valorA === 'desactivar') { grupo.adminOnly = false; db.saveNow(); await enviar(sock, remoteJid, '🔓 Modo solo-admin desactivado.'); }
      else await enviar(sock, remoteJid, `🔒 Solo-admin en este grupo: *${grupo.adminOnly ? 'ACTIVADO' : 'desactivado'}*\nCambia con: ${PREFIX}adminonly on | off`);
      break;
    }
    case 'gacha': case 'economy': case 'economia': {
      if (await soloAdmin()) break;
      const esGachaToggle = comando === 'gacha';
      const campo = esGachaToggle ? 'gachaOn' : 'economiaOn';
      const valorT = (args[0] || '').toLowerCase();
      if (valorT === 'on' || valorT === 'activar') { grupo[campo] = true; db.saveNow(); await enviar(sock, remoteJid, `${esGachaToggle ? '🎴 Gacha' : '💰 Economía'} *activado/a* en este grupo.`); }
      else if (valorT === 'off' || valorT === 'desactivar') { grupo[campo] = false; db.saveNow(); await enviar(sock, remoteJid, `${esGachaToggle ? '🎴 Gacha' : '💰 Economía'} desactivado/a en este grupo.`); }
      else await enviar(sock, remoteJid, `${esGachaToggle ? '🎴 Gacha' : '💰 Economía'}: *${grupo[campo] ? 'ACTIVADO' : 'desactivado'}*\nCambia con: ${PREFIX}${comando} on | off`);
      break;
    }
    case 'setwelcome': {
      if (await soloAdmin()) break;
      const nuevoB = argsTexto.trim();
      if (!nuevoB) { await enviar(sock, remoteJid, `👋 Escribe el texto de bienvenida (usa @usuario para mencionar):\n${PREFIX}setwelcome ¡Hola @usuario! Bienvenido a [grupo]`); break; }
      grupo.bienvenidaTexto = nuevoB;
      db.saveNow();
      await enviar(sock, remoteJid, '✅ Texto de bienvenida actualizado.');
      break;
    }
    case 'setbye': {
      if (await soloAdmin()) break;
      const nuevoBye = argsTexto.trim();
      if (!nuevoBye) { await enviar(sock, remoteJid, `👋 Escribe el texto de despedida:\n${PREFIX}setbye Adiós @usuario, te extrañaremos`); break; }
      grupo.despedidaTexto = nuevoBye;
      db.saveNow();
      await enviar(sock, remoteJid, '✅ Texto de despedida actualizado.');
      break;
    }
    case 'setgpname': {
      if (await soloAdmin()) break;
      const nuevoN = argsTexto.trim();
      if (!nuevoN) { await enviar(sock, remoteJid, `📛 Escribe el nuevo nombre: ${PREFIX}setgpname [nombre]`); break; }
      try { await sock.groupUpdateSubject(remoteJid, nuevoN); await enviar(sock, remoteJid, `✅ Nombre del grupo cambiado a *${nuevoN}*.`); }
      catch (_) { await enviar(sock, remoteJid, '❌ No pude cambiar el nombre. El bot debe ser admin.'); }
      break;
    }
    case 'setgpdesc': {
      if (await soloAdmin()) break;
      const nuevaD = argsTexto.trim();
      if (!nuevaD) { await enviar(sock, remoteJid, `📝 Escribe la nueva descripción: ${PREFIX}setgpdesc [texto]`); break; }
      try { await sock.groupUpdateDescription(remoteJid, nuevaD); await enviar(sock, remoteJid, '✅ Descripción del grupo actualizada.'); }
      catch (_) { await enviar(sock, remoteJid, '❌ No pude cambiar la descripción. El bot debe ser admin.'); }
      break;
    }
    case 'setgpbanner': {
      if (await soloAdmin()) break;
      await enviar(sock, remoteJid, '🖼️ Para cambiar la foto del grupo responde a una imagen con .setgpbanner');
      break;
    }
    case 'closet': case 'close': {
      if (await soloAdmin()) break;
      try { await sock.groupSettingUpdate(remoteJid, 'announcement'); await enviar(sock, remoteJid, '🔒 Grupo cerrado: solo los admins pueden enviar mensajes.'); }
      catch (_) { await enviar(sock, remoteJid, '❌ No pude cerrar el grupo. El bot debe ser admin.'); }
      break;
    }
    case 'open': case 'abrir': {
      if (await soloAdmin()) break;
      try { await sock.groupSettingUpdate(remoteJid, 'not_announcement'); await enviar(sock, remoteJid, '🔓 Grupo abierto: todos pueden enviar mensajes.'); }
      catch (_) { await enviar(sock, remoteJid, '❌ No pude abrir el grupo. El bot debe ser admin.'); }
      break;
    }

    // ---------- IA ----------
    case 'ia': case 'chatgpt': case 'gpt': {
      let preguntaIA = argsTexto.trim();
      if (!preguntaIA) {
        const citadoIA = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
        preguntaIA = citadoIA?.conversation || citadoIA?.extendedTextMessage?.text || '';
      }
      if (!preguntaIA) { await enviar(sock, remoteJid, `🤖 Pregúntame algo:\n${PREFIX}ia ¿Quién es Arima Kishou?`); break; }
      const avisoIA = await enviar(sock, remoteJid, '🤖 Pensando…');
      try {
        const respuestaIA = await responderIA(preguntaIA);
        await enviar(sock, remoteJid, `🤖 *${config.botName} IA*\n\n${respuestaIA.slice(0, 3800)}\n\n_${config.creatorCredit || 'By Joji Fan x Friends'}_`);
      } catch (e) {
        await enviar(sock, remoteJid, `❌ La IA no respondió ahora: ${e.message}`);
      }
      void avisoIA;
      break;
    }
    case 'nano': case 'nanobanana': {
      const descNano = argsTexto.trim();
      if (!descNano) {
        const citadoNano = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
        const textoNano = citadoNano?.conversation || citadoNano?.extendedTextMessage?.text || '';
        if (!textoNano) { await enviar(sock, remoteJid, `🍌 Describe la imagen: ${PREFIX}nano un zorro samurái al atardecer`); break; }
        await enviar(sock, remoteJid, '🍌 Generando imagen con tu descripción…');
        try {
          const bufNano = await generarImagen(textoNano);
          await sock.sendMessage(remoteJid, { image: bufNano, caption: `🍌 ${U.cortar(textoNano, 100)}` });
        } catch (e) { await enviar(sock, remoteJid, `❌ No pude generar la imagen: ${e.message}`); }
        break;
      }
      const avisoNano = await enviar(sock, remoteJid, '🍌 Generando imagen…');
      try {
        const bufNano2 = await generarImagen(descNano);
        await sock.sendMessage(remoteJid, { image: bufNano2, caption: `🍌 ${U.cortar(descNano, 100)}` });
      } catch (e) { await enviar(sock, remoteJid, `❌ No pude generar la imagen: ${e.message}`); }
      void avisoNano;
      break;
    }

    // ---------- PERFIL ----------
    case 'profile': case 'perfil': {
      const quienPf = objetivoDe(msg, texto) || sender;
      const uPf = db.getUser(quienPf, config.startingCredits);
      const pPf = db.getPerfil(quienPf);
      const bPf = db.getBanco(quienPf);
      const parejaPf = pPf.casadoCon ? '@' + U.jidNumber(pPf.casadoCon) : '—';
      await enviar(sock, remoteJid,
        `👤 *Perfil de @${U.jidNumber(quienPf)}*\n\n🏅 Nivel: *${pPf.nivel}* (${pPf.xp}/100 XP)\n💬 Mensajes: *${fmtNum(pPf.mensajes)}*\n💰 Créditos: *${fmtNum(uPf.creditos)}* · 🏦 Banco: *${fmtNum(bPf.deposito)}*\n${insignias({ ...uPf, _jid: quienPf }) ? insignias({ ...uPf, _jid: quienPf }) + '\n' : ''}📝 ${pPf.descripcion || 'Sin descripción (usa .setdescription)'}\n🎂 Nacimiento: ${pPf.nacimiento || '—'}\n⚧ Género: ${pPf.genero || '—'}\n💍 Casado/a con: ${parejaPf}`,
        { mentions: [quienPf] });
      break;
    }
    case 'level': case 'lvl': case 'nivel': {
      const pLv = db.getPerfil(sender);
      await enviar(sock, remoteJid, `🏅 *Tu nivel: ${pLv.nivel}*\n⭐ XP: ${pLv.xp}/100 para subir al ${pLv.nivel + 1}\n💬 Mensajes totales: ${fmtNum(pLv.mensajes)}\n\nEscribe en el grupo para ganar XP. Al subir de nivel ganas +50 créditos.`);
      break;
    }
    case 'count': case 'mensajes': {
      if (await soloGrupo()) break;
      const quienCt = objetivoDe(msg, texto) || sender;
      const actCt = (grupo.actividad || {})[quienCt];
      const pCt = db.getPerfil(quienCt);
      await enviar(sock, remoteJid, `💬 @${U.jidNumber(quienCt)} ha enviado *${fmtNum(actCt ? actCt.n : 0)}* mensajes en este grupo (${fmtNum(pCt.mensajes)} en total).`, { mentions: [quienCt] });
      break;
    }
    case 'marry': case 'casar': {
      const targetM = objetivoDe(msg, texto);
      if (!targetM || U.sameUser(targetM, sender)) { await enviar(sock, remoteJid, `💍 Menciona a tu amor: ${PREFIX}marry @usuario`); break; }
      const pM = db.getPerfil(sender);
      const pM2 = db.getPerfil(targetM);
      if (pM.casadoCon) { await enviar(sock, remoteJid, '💔 Ya estás casado/a. Usa .divorce primero.'); break; }
      if (pM2.casadoCon) { await enviar(sock, remoteJid, '💔 Esa persona ya está casada.'); break; }
      pM.casadoCon = targetM; pM.casadoDesde = Date.now();
      pM2.casadoCon = sender; pM2.casadoDesde = Date.now();
      db.saveNow();
      await enviar(sock, remoteJid, `💍 ¡Boda en el grupo! @${U.jidNumber(sender)} y @${U.jidNumber(targetM)} ahora son esposos. ¡Felicidades! 🎉`, { mentions: [sender, targetM] });
      break;
    }
    case 'divorce': case 'divorciar': {
      const pD = db.getPerfil(sender);
      if (!pD.casadoCon) { await enviar(sock, remoteJid, '💔 No estás casado/a.'); break; }
      const exP = pD.casadoCon;
      db.getPerfil(exP).casadoCon = '';
      db.getPerfil(exP).casadoDesde = 0;
      pD.casadoCon = ''; pD.casadoDesde = 0;
      db.saveNow();
      await enviar(sock, remoteJid, `💔 @${U.jidNumber(sender)} se divorció de @${U.jidNumber(exP)}.`, { mentions: [sender, exP] });
      break;
    }
    case 'setdescription': case 'setdesc': {
      const nuevaDesc = argsTexto.trim();
      if (!nuevaDesc) { await enviar(sock, remoteJid, `📝 Escribe tu descripción: ${PREFIX}setdescription [texto]`); break; }
      db.getPerfil(sender).descripcion = nuevaDesc.slice(0, 120);
      db.saveNow();
      await enviar(sock, remoteJid, '✅ Descripción actualizada. Mírala con .profile');
      break;
    }
    case 'setbirth': {
      const nuevoCumple = argsTexto.trim();
      if (!nuevoCumple) { await enviar(sock, remoteJid, `🎂 Escribe tu cumpleaños: ${PREFIX}setbirth 15/03/2000`); break; }
      db.getPerfil(sender).nacimiento = nuevoCumple.slice(0, 20);
      db.saveNow();
      await enviar(sock, remoteJid, '✅ Fecha de nacimiento guardada.');
      break;
    }
    case 'setgenre': {
      const nuevoGen = argsTexto.trim();
      if (!nuevoGen) { await enviar(sock, remoteJid, `⚧ Escribe tu género: ${PREFIX}setgenre [texto]`); break; }
      db.getPerfil(sender).genero = nuevoGen.slice(0, 20);
      db.saveNow();
      await enviar(sock, remoteJid, '✅ Género guardado en tu perfil.');
      break;
    }

    // ---------- BÚSQUEDA ----------
    case 'pinterest': case 'pin': case 'imagen': {
      const consultaPin = argsTexto.trim();
      if (!consultaPin) { await enviar(sock, remoteJid, `📌 Busca imágenes: ${PREFIX}pinterest [texto]`); break; }
      const avisoPin = await enviar(sock, remoteJid, `📌 Buscando “${U.cortar(consultaPin, 40)}” en Pinterest…`);
      try {
        const urlsPin = await Descargas.buscarPinterest(consultaPin, 5);
        if (!urlsPin.length) { await enviar(sock, remoteJid, '📌 No encontré imágenes con ese texto.'); break; }
        for (const uPin of urlsPin) {
          const bufPin = await U.cargarImagen(uPin).catch(() => null);
          if (bufPin) await sock.sendMessage(remoteJid, { image: bufPin, caption: `📌 ${U.cortar(consultaPin, 50)}` });
        }
      } catch (e) {
        await enviar(sock, remoteJid, `❌ Error al buscar en Pinterest: ${e.message}`);
      }
      void avisoPin;
      break;
    }
    case 'ytsearch': {
      const consultaYt = argsTexto.trim();
      if (!consultaYt) { await enviar(sock, remoteJid, `🔎 Busca videos: ${PREFIX}ytsearch [texto]`); break; }
      const avisoYt = await enviar(sock, remoteJid, '🔎 Buscando en YouTube…');
      try {
        const videos = await Descargas.buscarVideos(consultaYt, 5);
        if (!videos.length) { await enviar(sock, remoteJid, '🔎 Sin resultados.'); break; }
        const lineasYt = ['*🔎 Resultados de YouTube*', ''];
        videos.forEach((v, i) => lineasYt.push(`${i + 1}. *${U.cortar(v.titulo, 60)}*${v.duracion ? ` (${Math.floor(v.duracion / 60)}:${String(v.duracion % 60).padStart(2, '0')})` : ''}\n${v.url}`));
        lineasYt.push('', `Descarga con: ${PREFIX}play [nombre]`);
        await enviar(sock, remoteJid, lineasYt.join('\n'));
      } catch (e) { await enviar(sock, remoteJid, `❌ Error al buscar: ${e.message}`); }
      void avisoYt;
      break;
    }
    case 'tiktoksearch': case 'ttsearch': {
      const consultaTt = argsTexto.trim();
      if (!consultaTt) { await enviar(sock, remoteJid, `🎵 Busca TikToks: ${PREFIX}tiktoksearch [texto]`); break; }
      const avisoTt = await enviar(sock, remoteJid, '🎵 Buscando en TikTok…');
      try {
        const tts = await Descargas.buscarTikTok(consultaTt, 5);
        if (!tts.length) { await enviar(sock, remoteJid, '🎵 Sin resultados.'); break; }
        const lineasTt = ['*🎵 TikToks encontrados*', ''];
        tts.forEach((v, i) => lineasTt.push(`${i + 1}. *${U.cortar(v.titulo, 60)}*\n${v.url}`));
        await enviar(sock, remoteJid, lineasTt.join('\n'));
      } catch (e) { await enviar(sock, remoteJid, `❌ Error al buscar: ${e.message}`); }
      void avisoTt;
      break;
    }
    case 'wikipedia': case 'wiki': {
      const consultaWk = argsTexto.trim();
      if (!consultaWk) { await enviar(sock, remoteJid, `📚 Busca en Wikipedia: ${PREFIX}wikipedia [tema]`); break; }
      const avisoWk = await enviar(sock, remoteJid, '📚 Buscando en Wikipedia…');
      try {
        const articulo = await Descargas.buscarWikipedia(consultaWk);
        if (!articulo) { await enviar(sock, remoteJid, '📚 No encontré ese tema.'); break; }
        const textoWk = `📚 *${articulo.titulo}*\n\n${articulo.extracto}\n\n🔗 ${articulo.url}`;
        if (articulo.imagen) {
          const bufWk = await U.cargarImagen(articulo.imagen).catch(() => null);
          if (bufWk) await sock.sendMessage(remoteJid, { image: bufWk, caption: textoWk });
          else await enviar(sock, remoteJid, textoWk);
        } else await enviar(sock, remoteJid, textoWk);
      } catch (e) { await enviar(sock, remoteJid, `❌ Error: ${e.message}`); }
      void avisoWk;
      break;
    }
    case 'apk': case 'aptoide': {
      const consultaApk = argsTexto.trim();
      if (!consultaApk) { await enviar(sock, remoteJid, `📱 Busca una APK: ${PREFIX}apk [nombre de la app]`); break; }
      await enviar(sock, remoteJid, `📱 *${U.cortar(consultaApk, 40)}*\n\nDescarga oficial y segura:\n🔗 https://www.apkmirror.com/?q=${encodeURIComponent(consultaApk)}\n🔗 https://apkpure.com/search?q=${encodeURIComponent(consultaApk)}\n\n⚠️ Descarga solo desde fuentes oficiales.`);
      break;
    }

    // ---------- SOCKETS (sub-bots) ----------
    case 'code': case 'qr': {
      await enviar(sock, remoteJid, `🔌 *Sub-bots (sockets)*\n\nEsta versión de ${config.botName} se conecta con UN número (el tuyo).\nPara tener sub-bots, cada sub-bot necesita su propio número de WhatsApp vinculado.\n\n1) El dueño crea una carpeta nueva del bot.\n2) Corre el sub-bot y vincúlalo con otro número (código de 8 dígitos).\n3) Agrégalo a tus grupos como admin.\n\n¿Quieres que te prepare la guía? Pide al dueño que lo configure.`);
      break;
    }
    case 'bots': case 'sockets': {
      const activos = mem.sockets ? Object.keys(mem.sockets).length : 0;
      await enviar(sock, remoteJid, `🔌 *Sockets activos:* ${activos}\nEste bot principal es el socket #1. Los sub-bots se vinculan con su propio número (ver ${PREFIX}code).`);
      break;
    }
    case 'join': case 'unir': {
      if (!esDuenioFlag) { await enviar(sock, remoteJid, '🔌 Solo el dueño del bot puede usar este comando.'); break; }
      const linkJoin = (args[0] || '').trim();
      if (!linkJoin.includes('chat.whatsapp.com')) { await enviar(sock, remoteJid, `🔌 Pega el link de invitación:\n${PREFIX}join https://chat.whatsapp.com/xxxx`); break; }
      try {
        const codigoJoin = linkJoin.split('chat.whatsapp.com/')[1].split(/[?#\s]/)[0];
        await sock.groupAcceptInvite(codigoJoin);
        await enviar(sock, remoteJid, '✅ ¡Ya entré al grupo!');
      } catch (e) { await enviar(sock, remoteJid, `❌ No pude entrar: ${e.message}`); }
      break;
    }
    case 'leave': case 'salir': case 'logout': {
      if (!esDuenioFlag) { await enviar(sock, remoteJid, '👋 Solo el dueño puede sacar al bot del grupo.'); break; }
      if (!esGrupo) { await enviar(sock, remoteJid, '👋 Este comando es dentro de un grupo.'); break; }
      await enviar(sock, remoteJid, `👋 Me voy de este grupo.\n_${config.creatorCredit || 'By Joji Fan x Friends'}_`);
      try { await sock.groupLeave(remoteJid); } catch (_) {}
      break;
    }
    case 'setbotname': case 'setname': {
      if (!esDuenioFlag) { await enviar(sock, remoteJid, '📛 Solo el dueño puede cambiar el nombre del bot.'); break; }
      const nuevoNombreBot = argsTexto.trim();
      if (!nuevoNombreBot) { await enviar(sock, remoteJid, `📛 Escribe el nuevo nombre: ${PREFIX}setbotname [nombre]`); break; }
      try {
        await sock.updateProfileName(nuevoNombreBot);
        await enviar(sock, remoteJid, `✅ Nombre de perfil cambiado a *${nuevoNombreBot}* en WhatsApp.\nEl creador sigue siendo *${CREADOR_FIJO}* y el bot *${BOT_FIJO}*.\n_${CREDITO_FIJO}_`);
      } catch (e) { await enviar(sock, remoteJid, `❌ No pude cambiar el nombre: ${e.message}`); }
      break;
    }
    case 'setbanner': case 'setmenubanner': case 'setimage': case 'setpfp': {
      if (!esDuenioFlag) { await enviar(sock, remoteJid, '🖼️ Solo el dueño puede cambiar la imagen del bot.'); break; }
      const citadoBanner = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
      let bufferBanner = null;
      if (msg.message.imageMessage) {
        const streamB = await downloadContentFromMessage(msg.message.imageMessage, 'image');
        const chunksB = []; for await (const chB of streamB) chunksB.push(chB);
        bufferBanner = Buffer.concat(chunksB);
      } else if (citadoBanner && citadoBanner.imageMessage) {
        const streamB2 = await downloadContentFromMessage(citadoBanner.imageMessage, 'image');
        const chunksB2 = []; for await (const chB2 of streamB2) chunksB2.push(chB2);
        bufferBanner = Buffer.concat(chunksB2);
      }
      if (!bufferBanner) { await enviar(sock, remoteJid, `🖼️ Responde a una imagen con ${PREFIX}setbanner, o adjunta una imagen con ese texto.`); break; }
      try {
        fs.writeFileSync(path.resolve(config.menuImage), bufferBanner);
        delete mem.imagenesCache[config.menuImage];
        await enviar(sock, remoteJid, '✅ Imagen del menú actualizada. Prueba .menu');
      } catch (e) { await enviar(sock, remoteJid, `❌ No pude guardar la imagen: ${e.message}`); }
      break;
    }
    case 'reload': {
      if (!esDuenioFlag) { await enviar(sock, remoteJid, '🔄 Solo el dueño puede recargar el bot.'); break; }
      db.saveNow();
      await enviar(sock, remoteJid, '🔄 Bot recargado (datos guardados). Si cambiaste config.js, reinicia con npm start para aplicar todo.');
      break;
    }

    // ---------- STICKERS extendido ----------
    case 's': {
      // alias corto de .sticker: reutiliza la misma lógica marcando comando
      comando = 'sticker';
      // cae a la implementación de sticker abajo vía flag
      mem._forzarSticker = true;
      // replicar descarga simple (imagen adjunta o respondida)
      try {
        const encontradoS = buscarMediaMensaje(msg);
        let bufferS = null;
        if (encontradoS) bufferS = await descargarMediaMensaje(encontradoS.media, encontradoS.tipo, sock, msg, encontradoS);
        if (!bufferS) { await enviar(sock, remoteJid, `🖼️ Responde a una imagen/video/sticker con ${PREFIX}s`); break; }
        const esVideoS = encontradoS && encontradoS.tipo === 'video';
        let audioS = null;
        if (esVideoS) audioS = await extraerAudioSticker(bufferS).catch(() => null);
        const webpS = await aSticker(bufferS, { conSonido: !!audioS });
        if (audioS) await sock.sendMessage(remoteJid, { sticker: webpS, sound: audioS });
        else await sock.sendMessage(remoteJid, { sticker: webpS });
      } catch (e) {
        await enviar(sock, remoteJid, `❌ Error al crear el sticker: ${e.message}`);
      }
      break;
    }
    case 'toimg': case 'toimage': {
      const citadoTi = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
      if (!citadoTi || !citadoTi.stickerMessage) { await enviar(sock, remoteJid, `🖼️ Responde a un *sticker* con ${PREFIX}toimg para convertirlo en imagen.`); break; }
      try {
        const streamTi = await downloadContentFromMessage(citadoTi.stickerMessage, 'image');
        const chunksTi = []; for await (const chTi of streamTi) chunksTi.push(chTi);
        const bufTi = Buffer.concat(chunksTi);
        await sock.sendMessage(remoteJid, { image: bufTi, caption: '🖼️ Aquí está tu imagen' });
      } catch (e) { await enviar(sock, remoteJid, `❌ No pude convertirlo: ${e.message}`); }
      break;
    }
    case 'setmeta': {
      const metaTxt = argsTexto.trim();
      if (!metaTxt) { await enviar(sock, remoteJid, `🏷️ Uso: ${PREFIX}setmeta NombrePack\nEjemplo: ${PREFIX}setmeta Arima Kishou\n\nEl autor siempre es *${CREADOR_FIJO}* y no se puede cambiar.`); break; }
      const partesMeta = metaTxt.split('|').map((x) => x.trim());
      await enviar(sock, remoteJid, `🏷️ Metadatos del sticker:\n📦 Pack: *${BOT_FIJO}*\n✍️ Autor: *${CREADOR_FIJO}*\n\nLos stickers nuevos del bot siempre salen firmados con *${BOT_FIJO}* / *${CREADOR_FIJO}*.\n_${CREDITO_FIJO}_`);
      break;
    }
    case 'newpack': case 'stickerpack': case 'spack': {
      const nombrePack = argsTexto.trim() || 'Mi Pack';
      const idPack = packIdDe(nombrePack) + '-' + sender.replace(/[^0-9]/g, '').slice(-6);
      if (!db.data.packs[idPack]) db.data.packs[idPack] = { nombre: nombrePack, autor: CREADOR_FIJO, stickers: [] };
      db.saveNow();
      await enviar(sock, remoteJid, `📦 Pack *${nombrePack}* creado.\nAgrega stickers con: ${PREFIX}addsticker ${idPack} (respondiendo a una imagen)`);
      break;
    }
    case 'addsticker': {
      const idPackA = (args[0] || '').trim();
      const packA = db.data.packs[idPackA];
      if (!packA) { await enviar(sock, remoteJid, `📦 Ese pack no existe. Crea uno con ${PREFIX}newpack [nombre]`); break; }
      const encontradoA = buscarMediaMensaje(msg);
      let bufferA = null;
      if (encontradoA) bufferA = await descargarMediaMensaje(encontradoA.media, encontradoA.tipo, sock, msg, encontradoA);
      if (!bufferA) { await enviar(sock, remoteJid, `📦 Responde a una imagen/video/sticker con ${PREFIX}addsticker ${idPackA}`); break; }
      const webpA = await aSticker(bufferA);
      packA.stickers.push(webpA.toString('base64'));
      db.saveNow();
      await enviar(sock, remoteJid, `✅ Sticker agregado al pack *${packA.nombre}* (${packA.stickers.length} en total).`);
      break;
    }
    case 'packlist': case 'pack': case 'getpack': {
      const packs = Object.entries(db.data.packs);
      if (!packs.length) { await enviar(sock, remoteJid, `📦 Aún no hay packs. Crea uno con ${PREFIX}newpack [nombre]`); break; }
      const lineasPk = ['*📦 Packs de stickers*', ''];
      packs.forEach(([idPk, pk], i) => lineasPk.push(`${i + 1}. *${pk.nombre}* (${pk.stickers.length}) — id: ${idPk}`));
      lineasPk.push('', `Ver/enviar uno: ${PREFIX}getpack [id]`);
      await enviar(sock, remoteJid, lineasPk.join('\n'));
      break;
    }
    case 'delsticker': {
      const idPackD = (args[0] || '').trim();
      const idxD = parseInt((args[1] || '').replace(/\D/g, ''), 10);
      const packD = db.data.packs[idPackD];
      if (!packD || !idxD) { await enviar(sock, remoteJid, `🗑️ Uso: ${PREFIX}delsticker [packId] [número]`); break; }
      if (idxD < 1 || idxD > packD.stickers.length) { await enviar(sock, remoteJid, '🗑️ Número fuera de rango.'); break; }
      packD.stickers.splice(idxD - 1, 1);
      db.saveNow();
      await enviar(sock, remoteJid, `✅ Sticker #${idxD} borrado del pack *${packD.nombre}*.`);
      break;
    }

    // ---------- UTILS ----------
    case 'hd': case 'upscale': {
      const citadoHd = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
      let bufferHd = null;
      const descargarHd = async (mediaMsg) => {
        const streamHd = await downloadContentFromMessage(mediaMsg, 'image');
        const chunksHd = []; for await (const chHd of streamHd) chunksHd.push(chHd);
        return Buffer.concat(chunksHd);
      };
      if (msg.message.imageMessage) bufferHd = await descargarHd(msg.message.imageMessage);
      else if (citadoHd && citadoHd.imageMessage) bufferHd = await descargarHd(citadoHd.imageMessage);
      if (!bufferHd) { await enviar(sock, remoteJid, `🔍 Responde a una imagen con ${PREFIX}hd para mejorarla (reescalado 2x).`); break; }
      const avisoHd = await enviar(sock, remoteJid, '🔍 Mejorando imagen…');
      try {
        const dirHd = fs.mkdtempSync(path.join(require('os').tmpdir(), 'wa-hd-'));
        const entradaHd = path.join(dirHd, 'in.img');
        const salidaHd = path.join(dirHd, 'out.png');
        fs.writeFileSync(entradaHd, bufferHd);
        await new Promise((resolveHd, rejectHd) => {
          require('child_process').execFile('ffmpeg', ['-y', '-i', entradaHd, '-vf', 'scale=iw*2:ih*2:flags=lanczos,unsharp=5:5:1.0', salidaHd], { timeout: 90000 }, (errHd) => errHd ? rejectHd(errHd) : resolveHd());
        });
        const bufHd = fs.readFileSync(salidaHd);
        await sock.sendMessage(remoteJid, { image: bufHd, caption: '🔍 Imagen mejorada (HD)' });
        try { fs.rmSync(dirHd, { recursive: true, force: true }); } catch (_) {}
      } catch (e) { await enviar(sock, remoteJid, `❌ No pude mejorarla: ${e.message}`); }
      void avisoHd;
      break;
    }
    case 'getpic': case 'pfp': {
      const quienPic = objetivoDe(msg, texto) || sender;
      try {
        const urlPic = await sock.profilePictureUrl(quienPic, 'image');
        if (!urlPic) throw new Error('sin foto');
        const bufPic = await U.cargarImagen(urlPic);
        if (bufPic) await sock.sendMessage(remoteJid, { image: bufPic, caption: `🖼️ Foto de @${U.jidNumber(quienPic)}`, mentions: [quienPic] });
        else await enviar(sock, remoteJid, `🖼️ Foto de @${U.jidNumber(quienPic)}:\n${urlPic}`, { mentions: [quienPic] });
      } catch (_) {
        await enviar(sock, remoteJid, '🖼️ Esa persona no tiene foto pública o no pude obtenerla.');
      }
      break;
    }
    case 'tourl': {
      const citadoUrl = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
      let bufferUrl = null;
      const descargarUrl = async (mediaMsg) => {
        const streamU = await downloadContentFromMessage(mediaMsg, mediaMsg.mimetype?.startsWith('video') ? 'video' : 'image');
        const chunksU = []; for await (const chU of streamU) chunksU.push(chU);
        return Buffer.concat(chunksU);
      };
      if (msg.message.imageMessage) bufferUrl = await descargarUrl(msg.message.imageMessage);
      else if (msg.message.videoMessage) bufferUrl = await descargarUrl(msg.message.videoMessage);
      else if (citadoUrl && (citadoUrl.imageMessage || citadoUrl.videoMessage)) bufferUrl = await descargarUrl(citadoUrl.imageMessage || citadoUrl.videoMessage);
      if (!bufferUrl) { await enviar(sock, remoteJid, `🔗 Responde a una imagen/video con ${PREFIX}tourl para subirla y obtener link.`); break; }
      const avisoUrl = await enviar(sock, remoteJid, '🔗 Subiendo archivo…');
      try {
        const formUrl = new FormData();
        formUrl.append('file', new Blob([bufferUrl]), 'archivo.bin');
        const resUrl = await fetch('https://tmpfiles.org/api/v1/upload', { method: 'POST', body: formUrl, signal: AbortSignal.timeout(90000) });
        const dataUrl = await res.json().catch(() => ({}));
        const linkFinal = (dataUrl.data && dataUrl.data.url) || '';
        if (!linkFinal) throw new Error('el servidor de archivos no respondió');
        await enviar(sock, remoteJid, `🔗 *Tu link:*\n${linkFinal}\n\n_(válido aprox. 1 hora en tmpfiles.org)_`);
      } catch (e) {
        await enviar(sock, remoteJid, `❌ No pude subir el archivo: ${e.message}`);
      }
      void avisoUrl;
      break;
    }

    // ---------- .antilink ----------
    case 'antilink': {
      if (await soloAdmin()) break;
      const valor = (args[0] || '').toLowerCase();
      if (valor === 'on' || valor === 'activar') {
        grupo.antilink = true;
        db.save();
        await enviar(sock, remoteJid, '🔗 Anti-links *ACTIVADO*: los enlaces de usuarios normales se borrarán automáticamente.');
      } else if (valor === 'off' || valor === 'desactivar') {
        grupo.antilink = false;
        db.save();
        await enviar(sock, remoteJid, '🔗 Anti-links *desactivado*.');
      } else {
        await enviar(sock, remoteJid, `🔗 Anti-links en este grupo: *${grupo.antilink ? 'ACTIVADO' : 'desactivado'}*\nCambia con: ${PREFIX}antilink on  |  ${PREFIX}antilink off`);
      }
      break;
    }

    // ---------- Confirmación sí/no (para kickfantasmas) ----------
    case 'si':
    case 'sí': {
      const clave = remoteJid + '|' + sender;
      const pend = mem.confirmaciones[clave];
      if (!pend || pend.expira < Date.now()) {
        delete mem.confirmaciones[clave];
        await enviar(sock, remoteJid, 'ℹ️ No tienes ninguna confirmación pendiente.');
        break;
      }
      if (pend.accion === 'kickfantasmas') {
        delete mem.confirmaciones[clave];
        let ok = 0;
        let fallos = 0;
        for (const target of pend.targets) {
          // Doble chequeo de seguridad antes de expulsar
          if (esAdminDelGrupo(participantes, target) || esDuenio(target, sock)) continue;
          try {
            await sock.groupParticipantsUpdate(remoteJid, [target], 'remove');
            ok++;
          } catch (_) {
            fallos++;
          }
        }
        await enviar(sock, remoteJid, `👢 Expulsión de fantasmas completada: *${ok}* expulsado(s)${fallos ? `, ${fallos} con error (revisa permisos)` : ''}.`);
      }
      break;
    }

    case 'no': {
      const clave = remoteJid + '|' + sender;
      if (mem.confirmaciones[clave]) {
        delete mem.confirmaciones[clave];
        await enviar(sock, remoteJid, '✅ Confirmación cancelada. No se expulsó a nadie.');
      } else {
        await enviar(sock, remoteJid, 'ℹ️ No tienes ninguna confirmación pendiente.');
      }
      break;
    }

    default: {
      await enviar(sock, remoteJid, `❓ No conozco el comando *${PREFIX}${comando}*.\nEscribe *${PREFIX}menu* para ver la lista completa.`);
      break;
    }
  }

  db.save();
}

// ---------------- Helpers de grupo ----------------
function fmtFechaLarga(ts) {
  return new Date(ts).toLocaleString('es-ES', {
    day: '2-digit', month: 'long', year: 'numeric',
  });
}

function calcularFantasmas(grupo, participantes) {
  const limiteMs = (config.ghostInactiveDays || 7) * 24 * 60 * 60 * 1000;
  const ahora = Date.now();
  const resultado = [];
  for (const p of participantes || []) {
    const jid = U.normJid(p.id);
    const act = (grupo.actividad || {})[jid];
    if (!act || !act.ultimo) {
      resultado.push({ jid, motivo: 'nunca ha escrito' });
    } else if (ahora - act.ultimo > limiteMs) {
      const dias = Math.floor((ahora - act.ultimo) / (24 * 60 * 60 * 1000));
      resultado.push({ jid, motivo: `sin escribir hace ${dias} día(s)` });
    }
  }
  return resultado;
}

// ---------------- Arranque ----------------
connectToWhatsApp().catch((e) => {
  console.error('❌ Error fatal al iniciar:', e);
  process.exit(1);
});
