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
  // Igual que Wuzapi (media_sticker.go injectMediaEXIF): se copian los
  // chunks tal cual, se marca el flag EXIF en VP8X y el EXIF va AL FINAL.
  // En un WebP animado, meter el EXIF entre VP8X y ANIM rompe la
  // animacion (WhatsApp lo muestra como imagen congelada o vacio).
  let hayVP8X = false;
  let canvasW = 512;
  let canvasH = 512;
  let p = 12;
  while (p + 8 <= webpBuffer.length) {
    const id = webpBuffer.toString('ascii', p, p + 4);
    const sz = webpBuffer.readUInt32LE(p + 4);
    if (id === 'VP8X' && sz >= 10) {
      hayVP8X = true;
      canvasW = webpBuffer.readUIntLE(p + 8 + 4, 3) + 1;
      canvasH = webpBuffer.readUIntLE(p + 8 + 7, 3) + 1;
      break;
    }
    p += 8 + sz + (sz % 2);
  }
  const exifChunk = chunkRiff('EXIF', exif);
  const partes = [webpBuffer.subarray(0, 12)]; // RIFF + WEBP
  if (!hayVP8X) {
    // Sin VP8X (foto simple VP8/VP8L): WhatsApp no lee el EXIF suelto,
    // se crea un VP8X (canvas 512x512) con flag EXIF, como hace Wuzapi.
    const vp8x = Buffer.alloc(10);
    vp8x[0] = 0x08; // EXIF presente (sin animacion ni alpha forzado)
    vp8x.writeUIntLE(canvasW - 1, 4, 3);
    vp8x.writeUIntLE(canvasH - 1, 7, 3);
    partes.push(chunkRiff('VP8X', vp8x));
  }
  // Copiar todos los chunks originales (sin EXIF viejos) y marcar el
  // flag EXIF (0x08) en VP8X si existe.
  let q = 12;
  while (q + 8 <= webpBuffer.length) {
    const id = webpBuffer.toString('ascii', q, q + 4);
    const sz = webpBuffer.readUInt32LE(q + 4);
    const finChunk = Math.min(q + 8 + sz + (sz % 2), webpBuffer.length);
    if (id !== 'EXIF') {
      const chunk = Buffer.from(webpBuffer.subarray(q, finChunk)); // copia: se toca el flag
      if (id === 'VP8X' && sz >= 10) chunk[8] |= 0x08;
      partes.push(chunk);
    }
    q += 8 + sz + (sz % 2);
  }
  partes.push(exifChunk); // EXIF siempre al final del archivo
  const out = Buffer.concat(partes);
  out.writeUInt32LE(out.length - 8, 4); // tamaño RIFF correcto
  return out;
}

/**
 * Convierte un Buffer de imagen (jpg/png) a sticker WebP 512x512.
 * Estrategia: ffmpeg primero; si no está, ImageMagick; si ninguno, error claro.
 */
// Cuenta los frames de un WebP animado leyendo sus chunks (ANMF),
// sin depender de que ffmpeg pueda decodificar WebP animados.
// OJO: ffmpeg NO sabe leer WebP animados ("image data not found"),
// asi que validar el sticker animado decodificandolo con ffmpeg
// siempre fallaba y el bot caia a una foto estatica (1 frame).
// Por eso aqui solo se leen los chunks del archivo ya generado.
function contarFramesAnimados(webpBuffer) {
  if (!webpBuffer || webpBuffer.length < 21) return 0;
  if (webpBuffer.toString('ascii', 0, 4) !== 'RIFF' || webpBuffer.toString('ascii', 8, 12) !== 'WEBP') return 0;
  let frames = 0;
  let p = 12;
  while (p + 8 <= webpBuffer.length) {
    const id = webpBuffer.toString('ascii', p, p + 4);
    const sz = webpBuffer.readUInt32LE(p + 4);
    if (id === 'ANMF') frames++;
    p += 8 + sz + (sz % 2);
  }
  return frames;
}

// Detecta si el buffer de entrada es un video/GIF con movimiento
// (MP4/MOV/3GP por 'ftyp', WebM/Matroska, AVI o GIF), para no
// convertirlo nunca a foto estatica de un solo frame.
function esFuenteAnimada(buffer) {
  if (!buffer || buffer.length < 12) return false;
  const head = buffer.toString('ascii', 0, 6);
  if (head.startsWith('GIF87a') || head.startsWith('GIF89a')) return true;
  if (buffer.toString('ascii', 4, 8) === 'ftyp') return true; // mp4/mov/3gp/m4v
  if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) return true; // webm/matroska
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'AVI ') return true;
  // WebP animado de entrada (responder a un sticker animado con .sticker):
  // su chunk ANIM va justo despues del VP8X, en los primeros bytes.
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
    return buffer.toString('ascii', 0, 64).includes('ANIM');
  }
  return false;
}

// Limites oficiales de WhatsApp para stickers (README oficial de stickers):
// estatico <= 100 KB, animado <= 500 KB y <= 10 segundos de animacion.
// Si el sticker con sonido se pasa de eso, WhatsApp descarta el audio.
const MAX_ANIMADO_BYTES = 500 * 1024;
const MAX_ESTATICO_BYTES = 100 * 1024;

async function aSticker(buffer, opciones = {}) {
  const conSonido = !!opciones.conSonido;
  if (!buffer || buffer.length === 0) throw new Error('La imagen respondida está vacía');

  // WebP animado de entrada (responder a un sticker animado con .sticker):
  // ffmpeg no sabe decodificar WebP animados, asi que NO se pasa por
  // ffmpeg; se conserva la animacion tal cual y solo se le incrusta
  // la firma del bot (EXIF al final, igual que Wuzapi).
  if (contarFramesAnimados(buffer) > 1) {
    try {
      return conMetadatosWhatsApp(buffer, 'Arima Kishou', 'Joji Fan x Friends');
    } catch (e) {
      console.error('⚠️  No pude incrustar los metadatos del sticker animado:', e.message);
      return buffer;
    }
  }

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
      // NO se valida decodificando con ffmpeg: ffmpeg no sabe leer WebP
      // animados y siempre los rechazaba, dejando el sticker congelado.
      // Con sonido: max. 10 s (limite oficial) para que WhatsApp no
      // descarte el audio. Sin sonido: hasta 30 s como antes.
      const duracionMax = conSonido ? 10 : 30;
      const generarWebp = async (fps, calidad) => {
        await ejecutar('ffmpeg', [
          '-y', '-i', entrada,
          '-t', String(duracionMax),
          '-an',
          '-vf', `scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000,fps=${fps}`,
          '-loop', '0',
          '-c:v', 'libwebp',
          '-lossless', '0',
          '-q:v', String(calidad),
          salida,
        ]);
      };
      // Con sonido se genera liviano desde el inicio; sin sonido, solo
      // se regenera si se pasa del limite oficial de 500 KB.
      if (conSonido) await generarWebp(12, 60);
      else await generarWebp(15, 75);
      if (fs.existsSync(salida) && fs.statSync(salida).size > MAX_ANIMADO_BYTES) {
        console.error('⚠️  Sticker animado muy pesado (>500 KB); regenerando mas liviano conservando el movimiento.');
        await generarWebp(10, 50);
      }
      if (conSonido && fs.existsSync(salida) && fs.statSync(salida).size > MAX_ANIMADO_BYTES) {
        console.error('⚠️  Sticker con sonido aun pesado; ultima regeneracion muy liviana.');
        await generarWebp(8, 35);
      }
      // Control final leyendo los chunks: si venia de un video/GIF y el
      // resultado quedo con 0 o 1 frames, se avisa en el log, pero NO se
      // reemplaza por una foto estatica (eso congelaba el sticker).
      if (esFuenteAnimada(buffer) && fs.existsSync(salida)) {
        const frames = contarFramesAnimados(fs.readFileSync(salida));
        if (frames <= 1) {
          console.error(`⚠️  El sticker animado quedo con ${frames} frame(s); revisa el video de entrada.`);
        }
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
 * sticker con sonido de WhatsApp. Por defecto max. 10 s, para que el
 * audio termine junto con la animacion (limite oficial de WhatsApp).
 * Devuelve un Buffer o null si el video no tiene audio / falla.
 */
async function extraerAudioSticker(bufferVideo, duracionMaxSeg = 10) {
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
