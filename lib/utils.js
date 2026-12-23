'use strict';
/**
 * lib/utils.js — Utilidades compartidas: JIDs, texto, tiempo, imágenes.
 */
const fs = require('fs');
const path = require('path');

/** Normaliza un JID de usuario (quita sufijo :device conservando el dominio).
 *  Ej: '52123:22@s.whatsapp.net' -> '52123@s.whatsapp.net' */
function normJid(jid) {
  if (!jid) return '';
  return String(jid).replace(/:(\d+)@/, '@');
}

/** Extrae el número de un JID: '52123@s.whatsapp.net' -> '52123'. */
function jidNumber(jid) {
  return normJid(jid).split('@')[0];
}

/** Compara dos JIDs ignorando el sufijo :device. */
function sameUser(a, b) {
  return normJid(a) === normJid(b);
}

/** Formatea un timestamp como fecha legible. */
function fmtFecha(ts) {
  if (!ts) return 'nunca';
  return new Date(ts).toLocaleString('es-ES', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}

/** Tiempo restante legible: 4m 12s, 1h 5m, etc. */
function fmtRestante(ms) {
  if (ms <= 0) return '0s';
  const s = Math.floor(ms / 1000);
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  if (m < 60) return m + 'm ' + (s % 60) + 's';
  const h = Math.floor(m / 60);
  return h + 'h ' + (m % 60) + 'm';
}

/** Limpia y acorta un texto para mostrarlo. */
function cortar(texto, max = 40) {
  const t = String(texto || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

/** Detecta enlaces (http, www. y dominios comunes). */
function tieneLink(texto) {
  if (!texto) return false;
  return /(https?:\/\/|www\.)[^\s]+/i.test(texto) || /\b[a-z0-9-]+\.(com|net|org|io|gg|me|tv|xyz|info|biz|co|es|mx|ar|cl|pe|ve)\b/i.test(texto);
}

/**
 * Carga una imagen desde una URL o ruta local.
 * Devuelve un Buffer o null si no se puede (nunca lanza error).
 */
async function cargarImagen(src) {
  if (!src) return null;
  try {
    if (/^https?:\/\//i.test(src)) {
      const res = await fetch(src);
      if (!res.ok) return null;
      return Buffer.from(await res.arrayBuffer());
    }
    const ruta = path.resolve(src);
    if (fs.existsSync(ruta)) return fs.readFileSync(ruta);
    return null;
  } catch (_) {
    return null;
  }
}

/** Normaliza un texto para comparar repeticiones (sin mayúsculas ni espacios extra). */
function normalizarTexto(texto) {
  return String(texto || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

module.exports = {
  normJid,
  jidNumber,
  sameUser,
  fmtFecha,
  fmtRestante,
  cortar,
  tieneLink,
  cargarImagen,
  normalizarTexto,
};
