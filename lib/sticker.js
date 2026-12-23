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

  // EXIF de WhatsApp (22 bytes de cabecera + JSON justo despues):
  //   II*\0 | IFD=8 | entradas=1 | tag 0x5741 | tipo 7 | count=lenJSON(4B) | offset=22(4B) | JSON
  // OJO layout TIFF real: count va en bytes 14-17 y offset en 18-21.
  // (Antes iban en 16/20: el JSON tapaba el offset y WhatsApp no leia nada.)
  // Verificado con lector TIFF (PIL): tag 0x5741 devuelve el JSON correcto.
  const exif = Buffer.alloc(22 + jsonBuf.length);
  exif.write('II', 0, 'ascii');
  exif.writeUInt16LE(0x2a, 2);
  exif.writeUInt32LE(0x08, 4);
  exif.writeUInt16LE(0x01, 8);
  exif.writeUInt16LE(0x5741, 10);
  exif.writeUInt16LE(0x0007, 12);
  exif.writeUInt32LE(jsonBuf.length, 14);
  exif.writeUInt32LE(22, 18); // offset del JSON dentro del EXIF
  jsonBuf.copy(exif, 22);

  if (webpBuffer.toString('ascii', 0, 4) !== 'RIFF' || webpBuffer.toString('ascii', 8, 12) !== 'WEBP') {
    throw new Error('WebP invalido para metadatos');
  }
  function chunkRiff(tag, data) {
    const h = Buffer.alloc(8);
    h.write(tag, 0, 'ascii');
    h.writeUInt32LE(data.length, 4);
    const pad = data.length % 2 === 1 ? Buffer.from([0]) : Buffer.alloc(0);
    return Buffer.concat([h, data, pad]);
  }
  // Buscar si ya hay VP8X y donde termina; leer canvas si existe.
  let vp8xEnd = -1;
  let vp8xFlagsPos = -1;
  let canvasW = 512;
  let canvasH = 512;
  let p = 12;
  while (p + 8 <= webpBuffer.length) {
    const id = webpBuffer.toString('ascii', p, p + 4);
    const sz = webpBuffer.readUInt32LE(p + 4);
    if (id === 'VP8X' && sz >= 10) {
      vp8xFlagsPos = p + 8;
      canvasW = webpBuffer.readUIntLE(p + 8 + 4, 3) + 1;
      canvasH = webpBuffer.readUIntLE(p + 8 + 7, 3) + 1;
      vp8xEnd = p + 8 + sz + (sz % 2);
      break;
    }
    p += 8 + sz + (sz % 2);
  }
  const exifChunk = chunkRiff('EXIF', exif);
  let out;
  if (vp8xEnd >= 0) {
    // Ya hay VP8X: insertar EXIF justo despues y marcar flag EXIF (0x08).
    out = Buffer.concat([
      webpBuffer.subarray(0, vp8xEnd),
      exifChunk,
      webpBuffer.subarray(vp8xEnd),
    ]);
    out[vp8xFlagsPos] |= 0x08;
  } else {
    // Sin VP8X (foto simple VP8/VP8L): WhatsApp no lee el EXIF suelto.
    // Se envuelve en VP8X (canvas 512x512, flag EXIF) + EXIF + imagen.
    const vp8x = Buffer.alloc(10);
    vp8x[0] = 0x08; // EXIF presente (sin animacion ni alpha forzado)
    vp8x.writeUIntLE(canvasW - 1, 4, 3);
    vp8x.writeUIntLE(canvasH - 1, 7, 3);
    out = Buffer.concat([
      webpBuffer.subarray(0, 12), // RIFF + WEBP
      chunkRiff('VP8X', vp8x),
      exifChunk,
      webpBuffer.subarray(12), // VP8 / VP8L original
    ]);
  }
  out.writeUInt32LE(out.length - 8, 4); // tamaño RIFF correcto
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
