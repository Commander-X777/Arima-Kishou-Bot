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
      await ejecutar('ffmpeg', [
        '-y', '-i', entrada,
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
    const webp = fs.readFileSync(salida);
    if (!webp || webp.length === 0) throw new Error('El sticker salió vacío');
    return webp;
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
}

module.exports = { aSticker };
