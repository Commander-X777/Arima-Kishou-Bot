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
const U = require('./lib/utils');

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
};
const GRUPO_CACHE_MS = 5 * 60 * 1000; // 5 minutos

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

// ---------------- Permisos ----------------
function esDuenio(jid) {
  if (!config.ownerNumber) return false;
  return U.sameUser(jid, config.ownerNumber + '@s.whatsapp.net');
}

function esAdminDelGrupo(participantes, jid) {
  const p = (participantes || []).find((x) => U.sameUser(x.id, jid));
  return !!(p && (p.admin === 'admin' || p.admin === 'superadmin'));
}

function esSuperAdmin(participantes, jid) {
  const p = (participantes || []).find((x) => U.sameUser(x.id, jid));
  return !!(p && p.admin === 'superadmin');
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

// ---------------- Extraer objetivo (@mención o respuesta) ----------------
function objetivoDe(msg, texto) {
  const ctx = msg.message?.extendedTextMessage?.contextInfo;
  const mencionados = ctx?.mentionedJid || [];
  if (mencionados.length) return U.normJid(mencionados[0]);
  const args = texto.trim().split(/\s+/).slice(1);
  for (const a of args) {
    const limpio = a.replace(/[^0-9]/g, '');
    if (limpio.length >= 7) return limpio + '@s.whatsapp.net';
  }
  if (ctx?.participant) return U.normJid(ctx.participant);
  return null;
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
    if (type !== 'notify') return;
    for (const msg of messages) {
      try {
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
        const userJid = U.normJid(p.id);
        const botJidRaw = sock.user?.id ? U.normJid(sock.user.id) : '';
        const botJid = botJidRaw.includes('@') ? botJidRaw : botJidRaw + '@s.whatsapp.net';
        if (action === 'add' && botJid && botJidRaw && U.sameUser(userJid, botJid)) {
          try {
            const meta2 = await obtenerMetaGrupo(sock, groupJid, true).catch(() => null);
            const soyAdmin = meta2 ? esAdminDelGrupo(meta2.participants || [], botJid) : true;
            if (soyAdmin || !meta2) {
              await enviarPresentacionBot(sock, groupJid);
            } else {
              await enviar(sock, groupJid, `${config.presentationText || 'Soy Arima Kishou, el mejor bot de gestión del mundo y gratis'}\n\n${config.creatorCredit || 'By Joji Fan x Friends'}\n\n⚠️ Hazme admin para poder gestionar el grupo.`);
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
          const texto =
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

// ---------------- Manejador principal de mensajes ----------------
async function manejarMensaje(sock, msg) {
  if (!msg.message) return;
  const remoteJid = msg.key.remoteJid;
  if (!remoteJid) return;
  const esGrupo = remoteJid.endsWith('@g.us');
  const senderRaw = esGrupo ? (msg.key.participant || '') : remoteJid;
  const sender = U.normJid(senderRaw);
  if (!sender || sender === 'status@broadcast') return;
  // Si el bot esta conectado con TU numero, WhatsApp marca tus mensajes como fromMe.
  // En ese caso SI procesamos tus comandos (eres el duenio probando tu bot).
  // Los mensajes que envia el propio bot nunca empiezan con el prefijo, asi que no hay bucle.
  if (msg.key.fromMe) {
    const textoPrevio =
      msg.message.conversation ||
      msg.message.extendedTextMessage?.text ||
      msg.message.imageMessage?.caption ||
      msg.message.videoMessage?.caption ||
      '';
    if (!detectarPrefijo(String(textoPrevio).trim())) return;
  }

  const textoCrudo =
    msg.message.conversation ||
    msg.message.extendedTextMessage?.text ||
    msg.message.imageMessage?.caption ||
    msg.message.videoMessage?.caption ||
    '';
  const texto = textoCrudo.trim();
  const prefijoUsado = detectarPrefijo(texto);
  const esComando = !!prefijoUsado;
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
    const ahora = Date.now();
    if (ahora - (user.ultimaGanancia || 0) >= (config.creditEarnCooldownSec || 60) * 1000) {
      user.creditos += config.creditsPerMessage || 2;
      user.ultimaGanancia = ahora;
    }

    // ¿Está muteado?
    const muteExpira = db.muteInfo(remoteJid, sender);
    const estaMuteado = muteExpira !== null && muteExpira !== undefined;
    if (estaMuteado && !esDuenio(sender)) {
      await borrarMensaje(sock, msg);
      // Si el mute era temporal y ya expiró, muteInfo ya lo limpió.
      return;
    }

    // Anti-spam (solo si el anti-spam global está activo y no es admin/dueño)
    const esAdmin = esAdminDelGrupo(participantes, sender);
    if (config.antiSpamEnabled && !esAdmin && !esDuenio(sender) && !db.hasItem(sender, 'antimute')) {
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
    if (grupo.antilink && texto && U.tieneLink(texto) && !esAdmin && !esDuenio(sender)) {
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

  // ---- Parseo del comando ----
  const partes = texto.slice((prefijoUsado || PREFIX).length).trim().split(/\s+/);
  const comando = (partes[0] || '').toLowerCase();
  const args = partes.slice(1);
  const argsTexto = texto.slice((prefijoUsado || PREFIX).length + (partes[0] || '').length).trim();

  const esAdmin = esGrupo ? esAdminDelGrupo(participantes, sender) : false;
  const esDuenioFlag = esDuenio(sender);

  const soloGrupo = async () => {
    if (!esGrupo) { await enviar(sock, remoteJid, '⚠️ Este comando solo funciona dentro de un grupo.'); return true; }
    return false;
  };
  const soloAdmin = async () => {
    if (!esGrupo) { await enviar(sock, remoteJid, '⚠️ Este comando solo funciona dentro de un grupo.'); return true; }
    if (!esAdmin && !esDuenioFlag) { await enviar(sock, remoteJid, '🛡️ Solo los administradores del grupo pueden usar este comando.'); return true; }
    return false;
  };

  switch (comando) {
    // ---------- .menu ----------
    case 'menu':
    case 'ayuda':
    case 'help': {
      await enviarConImagen(sock, remoteJid, config.menuImage, textoMenu());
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
      const expulsables = lista.filter((f) => !esAdminDelGrupo(participantes, f.jid) && !esDuenio(f.jid));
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
      if (!target) { await enviar(sock, remoteJid, `⚠️ Menciona a un usuario: ${PREFIX}mute @usuario`); break; }
      if (U.sameUser(target, sender) && !esDuenioFlag) { await enviar(sock, remoteJid, '⚠️ No puedes silenciarte a ti mismo.'); break; }
      if (esDuenio(target)) { await enviar(sock, remoteJid, '👑 No puedo silenciar al dueño del bot.'); break; }
      if (esAdminDelGrupo(participantes, target) && !esDuenioFlag) { await enviar(sock, remoteJid, '🛡️ No puedes silenciar a un admin del grupo.'); break; }
      db.mutear(remoteJid, target, 0); // permanente hasta .unmute
      await enviar(sock, remoteJid, `🔇 @${U.jidNumber(target)} fue silenciado. Sus mensajes se borrarán automáticamente.\nPara quitarlo: ${PREFIX}unmute @usuario`, { mentions: [target] });
      break;
    }

    // ---------- .unmute ----------
    case 'unmute': {
      if (await soloAdmin()) break;
      const target = objetivoDe(msg, texto);
      if (!target) { await enviar(sock, remoteJid, `⚠️ Menciona a un usuario: ${PREFIX}unmute @usuario`); break; }
      db.desmutear(remoteJid, target);
      await enviar(sock, remoteJid, `🔊 @${U.jidNumber(target)} ya no está silenciado.`, { mentions: [target] });
      break;
    }

    // ---------- .kick ----------
    case 'kick': {
      if (await soloAdmin()) break;
      const target = objetivoDe(msg, texto);
      if (!target) { await enviar(sock, remoteJid, `⚠️ Menciona a un usuario: ${PREFIX}kick @usuario`); break; }
      if (U.sameUser(target, sender) && !esDuenioFlag) { await enviar(sock, remoteJid, '⚠️ No puedes expulsarte a ti mismo.'); break; }
      if (esDuenio(target)) { await enviar(sock, remoteJid, '👑 No puedo expulsar al dueño del bot.'); break; }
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
        const citado = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
        const ctx = msg.message?.extendedTextMessage?.contextInfo;
        let bufferMedia = null;

        const descargar = async (mediaMsg) => {
          const stream = await downloadContentFromMessage(mediaMsg, mediaMsg.mimetype?.startsWith('video') ? 'video' : 'image');
          const chunks = [];
          for await (const chunk of stream) chunks.push(chunk);
          return Buffer.concat(chunks);
        };

        // 1) Imagen/video adjunto en el mismo mensaje (caption .sticker)
        if (msg.message.imageMessage) {
          bufferMedia = await descargar(msg.message.imageMessage);
        } else if (msg.message.videoMessage) {
          bufferMedia = await descargar(msg.message.videoMessage);
        }

        // 2) Imagen/video respondido (reply)
        if (!bufferMedia && citado && (citado.imageMessage || citado.videoMessage)) {
          bufferMedia = await descargar(citado.imageMessage || citado.videoMessage);
        }

        // 3) Respaldo: primer media del mensaje citado con cualquier clave
        if (!bufferMedia && citado) {
          for (const k of Object.keys(citado)) {
            if (k.endsWith('Message') && citado[k] && (citado[k].mimetype || citado[k].url || citado[k].mediaKey)) {
              try { bufferMedia = await descargar(citado[k]); } catch (_) {}
              if (bufferMedia) break;
            }
          }
        }

        if (!bufferMedia || bufferMedia.length === 0) {
          await enviar(sock, remoteJid, `🖼️ No encontré ninguna imagen/video.\n\nForma correcta: deja el dedo apretado sobre una foto → Responder → escribe *${PREFIX}sticker*`);
          break;
        }

        if (avisoSticker) {
          await enviar(sock, remoteJid, `✅ Imagen recibida (${Math.round(bufferMedia.length / 1024)} KB). Convirtiendo…`);
        }
        const webp = await aSticker(bufferMedia);
        // Si venia de un VIDEO con sonido, el sticker suena igual que el video
        const esVideo = !!(msg.message.videoMessage || citado?.videoMessage);
        let audioSticker = null;
        if (esVideo) {
          audioSticker = await extraerAudioSticker(bufferMedia).catch(() => null);
        }
        if (audioSticker) {
          await sock.sendMessage(remoteJid, { sticker: webp, sound: audioSticker });
          await enviar(sock, remoteJid, '🔊 Sticker con audio creado (con el sonido del video).');
        } else {
          await sock.sendMessage(remoteJid, { sticker: webp });
        }
      } catch (e) {
        console.error('⚠️ Error en .sticker:', e.message);
        await enviar(sock, remoteJid, `❌ Error al crear el sticker: ${e.message}\n\nEn Termux instala las herramientas:\npkg install ffmpeg imagemagick -y`);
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
        await sock.sendMessage(remoteJid, {
          audio: cancion.audio,
          mimetype: 'audio/ogg; codecs=opus',
          ptt: true,
          fileName: `${cancion.titulo}.opus`,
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
          if (esAdminDelGrupo(participantes, target) || esDuenio(target)) continue;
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
