'use strict';
/**
 * lib/sticker.js — Convierte una imagen/video en sticker WebP.
 * Usa ffmpeg + ImageMagick (convert/magick), instalados con:
 *   Termux:  pkg install ffmpeg imagemagick
 *   Linux:   sudo apt install ffmpeg imagemagick
 * Si no están instalados, lanza un error claro que el bot muestra al usuario.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

function hayComando(cmd) {
  return new Promise((resolve) => {
    execFile(cmd, ['-version'], { timeout: 5000 }, (err) => resolve(!err));
  });
}

function ejecutar(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 60000, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message || '').toString().slice(0, 300)));
      else resolve(stdout);
    });
  });
}

let cacheMagick = null;
async function comandoMagick() {
  if (cacheMagick !== null) return cacheMagick;
  if (await hayComando('magick')) cacheMagick = 'magick';
  else if (await hayComando('convert')) cacheMagick = 'convert';
  else cacheMagick = '';
  return cacheMagick;
}

/**
 * Incrusta los metadatos de WhatsApp dentro del WebP (chunk EXIF):
 * nombre del pack y autor. Al tocar el sticker en WhatsApp se ve:
 *   Pack:  Arima Kishou
 *   Autor: Joji Fan x Friends
 */
function conMetadatosWhatsApp(webpBuffer, packName, publisher) {
  const json = JSON.stringify({
    'sticker-pack-id': 'arima-kishou-joji-fan-x-friends',
    'sticker-pack-name': packName,
    'sticker-pack-publisher': publisher,
    'sticker-pack-description': 'Stickers creados por Arima Kishou, el mejor bot de gestion del mundo y gratis. By Joji Fan x Friends',
    'emojis': ['🤖', '⚔️', '✨'],
  });
  const jsonBuf = Buffer.from(json, 'utf8');

  // Cabecera TIFF little-endian de WhatsApp: "II*\0" + offset IFD (8) + 1 entrada + tag 0x5741 ("WA") con el JSON
  const header = Buffer.alloc(14 + jsonBuf.length);
  header.write('II', 0, 'ascii');
  header.writeUInt16LE(0x2a, 2);
  header.writeUInt32LE(0x08, 4);
  header.writeUInt16LE(0x01, 8);
  header.writeUInt16LE(0x5741, 10);
  header.writeUInt32LE(0x0007, 12); // tipo UNDEFINED (7)
  // El conteo y el puntero van justo después en el formato real de WhatsApp:
  // reconstruimos el bloque EXIF completo correctamente abajo.
  const exif = Buffer.alloc(22 + jsonBuf.length);
  exif.write('II', 0, 'ascii');
  exif.writeUInt16LE(0x2a, 2);
  exif.writeUInt32LE(0x08, 4);
  exif.writeUInt16LE(0x01, 8);
  exif.writeUInt16LE(0x5741, 10);
  exif.writeUInt32LE(0x0007, 12);
  exif.writeUInt32LE(jsonBuf.length, 16);
  exif.writeUInt32LE(22, 20); // offset del JSON dentro del EXIF
  jsonBuf.copy(exif, 22);

  // Insertar chunk EXIF en el WebP (RIFF ... WEBP). Si ya hubiera EXIF, se reemplaza el tamaño.
  const riffSize = webpBuffer.length - 8;
  const chunkHeader = Buffer.alloc(8);
  chunkHeader.write('EXIF', 0, 'ascii');
  chunkHeader.writeUInt32LE(exif.length, 4);
  const pad = exif.length % 2 === 1 ? Buffer.from([0]) : Buffer.alloc(0);
  const nuevoRiffSize = riffSize + chunkHeader.length + exif.length + pad.length;
  const out = Buffer.alloc(8 + nuevoRiffSize);
  webpBuffer.copy(out, 0, 0, 8); // RIFF + tamaño (se sobrescribe abajo)
  out.writeUInt32LE(nuevoRiffSize, 4);
  webpBuffer.copy(out, 8, 12); // desde 'WEBP'
  let pos = webpBuffer.length;
  chunkHeader.copy(out, pos); pos += 8;
  exif.copy(out, pos); pos += exif.length;
  if (pad.length) { pad.copy(out, pos); pos += pad.length; }
  return out;
}

/**
 * Convierte un Buffer de imagen (jpg/png) a sticker WebP 512x512.
 * Estrategia: ffmpeg primero; si no está, ImageMagick; si ninguno, error claro.
 */
async function aSticker(buffer) {
  if (!buffer || buffer.length === 0) throw new Error('La imagen respondida está vacía');

  const tieneFfmpeg = await hayComando('ffmpeg');
  const magick = await comandoMagick();

  if (!tieneFfmpeg && !magick) {
    throw new Error(
      'Faltan ffmpeg e imagemagick en el servidor. Instálalos con:\n' +
      '• Termux: pkg install ffmpeg imagemagick\n' +
      '• Linux: sudo apt install ffmpeg imagemagick'
    );
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-sticker-'));
  const entrada = path.join(dir, 'entrada.img');
  const salida = path.join(dir, 'salida.webp');
  try {
    fs.writeFileSync(entrada, buffer);

    if (tieneFfmpeg) {
      // Escala a 512x512 con fondo transparente y padding, 15 fps, WebP animado si es video.
      // -t 30 limita videos largos (WhatsApp acepta stickers animados cortos).
      await ejecutar('ffmpeg', [
        '-y', '-i', entrada,
        '-t', '30',
        '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000,fps=15',
        '-loop', '0',
        '-c:v', 'libwebp',
        '-lossless', '0',
        '-q:v', '75',
        salida,
      ]);
    } else {
      // ImageMagick: redimensiona y centra sobre lienzo transparente 512x512.
      await ejecutar(magick, [
        entrada,
        '-resize', '512x512',
        '-background', 'none',
        '-gravity', 'center',
        '-extent', '512x512',
        salida,
      ]);
    }

    if (!fs.existsSync(salida)) throw new Error('No se pudo generar el sticker');
    let webp = fs.readFileSync(salida);
    if (!webp || webp.length === 0) throw new Error('El sticker salió vacío');
    // Firma del bot dentro del sticker: pack + autor
    try {
      const config = require('../config');
      // Autor FIJO: siempre Joji Fan x Friends, sin importar config.js
      webp = conMetadatosWhatsApp(webp, 'Arima Kishou', 'Joji Fan x Friends');
    } catch (e) {
      console.error('⚠️  No pude incrustar los metadatos del sticker:', e.message);
    }
    return webp;
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
}

/**
 * Extrae el audio de un video y lo convierte a Ogg Opus listo para
 * sticker con sonido de WhatsApp (max. 30 s y ~1 MB).
 * Devuelve un Buffer o null si el video no tiene audio / falla.
 */
async function extraerAudioSticker(bufferVideo, duracionMaxSeg = 30) {
  if (!bufferVideo || bufferVideo.length === 0) return null;
  if (!(await hayComando('ffmpeg'))) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-sticker-audio-'));
  const entrada = path.join(dir, 'entrada');
  const salida = path.join(dir, 'audio.ogg');
  try {
    fs.writeFileSync(entrada, bufferVideo);
    await ejecutar('ffmpeg', [
      '-y', '-i', entrada,
      '-t', String(duracionMaxSeg),
      '-vn',
      '-ac', '1',
      '-ar', '16000',
      '-c:a', 'libopus',
      '-b:a', '24k',
      '-vbr', 'on',
      salida,
    ]);
    if (!fs.existsSync(salida)) return null;
    const ogg = fs.readFileSync(salida);
    if (!ogg || ogg.length < 500) return null;
    if (ogg.length > 1024 * 1024) return null;
    return ogg;
  } catch (_) {
    return null;
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
}

module.exports = { aSticker, extraerAudioSticker };
