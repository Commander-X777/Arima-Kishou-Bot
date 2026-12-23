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

  // Insertar el chunk EXIF en el orden correcto del RIFF:
  //   VP8X (ext) -> EXIF -> ... resto de chunks (ANIM/ANMF, VP8 , etc.)
  // ANTES se agregaba al final del archivo: en WebP animado eso corrompe
  // el archivo y WhatsApp lo muestra VACIO. Ahora se inserta justo
  // despues del VP8X y se marca el flag EXIF (0x08) del VP8X.
  if (webpBuffer.toString('ascii', 0, 4) !== 'RIFF' || webpBuffer.toString('ascii', 8, 12) !== 'WEBP') {
    throw new Error('WebP invalido para metadatos');
  }
  let insertPos = webpBuffer.length; // sin VP8X: al final (estatico simple)
  let vp8xFlagsPos = -1;
  let p = 12;
  while (p + 8 <= webpBuffer.length) {
    const id = webpBuffer.toString('ascii', p, p + 4);
    const sz = webpBuffer.readUInt32LE(p + 4);
    if (id === 'VP8X') {
      vp8xFlagsPos = p + 8; // primer byte del payload: flags
      insertPos = p + 8 + sz + (sz % 2);
      break;
    }
    p += 8 + sz + (sz % 2);
  }
  const chunkHeader = Buffer.alloc(8);
  chunkHeader.write('EXIF', 0, 'ascii');
  chunkHeader.writeUInt32LE(exif.length, 4);
  const pad = exif.length % 2 === 1 ? Buffer.from([0]) : Buffer.alloc(0);
  const nuevoRiffSize = (webpBuffer.length - 8) + chunkHeader.length + exif.length + pad.length;
  const out = Buffer.alloc(8 + nuevoRiffSize);
  // Reconstruir en orden, sin copias encimadas:
  //   RIFF+size+WEBP | antes de insertPos | EXIF | resto
  out.write('RIFF', 0, 'ascii');
  out.writeUInt32LE(nuevoRiffSize, 4);
  out.write('WEBP', 8, 'ascii');
  webpBuffer.copy(out, 12, 12, insertPos); // chunks antes del punto de insercion
  if (vp8xFlagsPos >= 0) out[vp8xFlagsPos] |= 0x08; // flag EXIF presente
  let pos = insertPos;
  chunkHeader.copy(out, pos); pos += 8;
  exif.copy(out, pos); pos += exif.length;
  if (pad.length) { pad.copy(out, pos); pos += pad.length; }
  webpBuffer.copy(out, pos, insertPos); // resto de chunks (ANIM/ANMF, VP8, etc.)
  return out;
}

/**
 * Convierte un Buffer de imagen (jpg/png) a sticker WebP 512x512.
 * Estrategia: ffmpeg primero; si no está, ImageMagick; si ninguno, error claro.
 */
// Valida que un WebP se pueda decodificar (ffmpeg -frames:v 1).
// Algunos ffmpeg de Termux generan WebP animados invalidos que WhatsApp
// muestra VACIOS, aunque el archivo pese. Si no decodifica, no se envia.
async function webpDecodifica(rutaWebp) {
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-sticker-check-'));
    const png = path.join(dir, 'check.png');
    try {
      await ejecutar('ffmpeg', ['-y', '-v', 'error', '-i', rutaWebp, '-frames:v', '1', png]);
      return fs.existsSync(png) && fs.statSync(png).size > 0;
    } finally {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    }
  } catch (_) {
    return false;
  }
}

// Genera un WebP estatico valido (primer frame) desde el mismo origen.
// Respaldo para stickers con audio: WhatsApp muestra la imagen + sonido
// en vez de un sticker vacio.
async function webpEstaticoValido(entrada, salida) {
  await ejecutar('ffmpeg', [
    '-y', '-i', entrada,
    '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000',
    '-frames:v', '1',
    '-c:v', 'libwebp',
    '-lossless', '0',
    '-q:v', '75',
    salida,
  ]);
}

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
      // Si el animado quedo invalido (WhatsApp lo muestra vacio), se
      // regenera como WebP estatico del primer frame, que siempre decodifica.
      if (!(await webpDecodifica(salida))) {
        console.error('⚠️  WebP animado invalido detectado; usando primer frame estatico valido.');
        await webpEstaticoValido(entrada, salida);
      }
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
