'use strict';
/**
 * lib/musica.js — Busca y descarga canciones de YouTube como audio.
 * Usa yt-dlp (Python). En Termux se instala con:
 *   pkg install python -y && pip install yt-dlp
 * Si yt-dlp no está instalado, lanza un error claro con la solución.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

function ejecutar(cmd, args, timeoutMs = 180000) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const detalle = (stderr || err.message || '').toString().split('\n').slice(-3).join(' ').trim();
        reject(new Error(detalle || err.message));
      } else {
        resolve(stdout);
      }
    });
  });
}

/**
 * Busca una canción y devuelve { titulo, duracionSeg, url, autor, vistas }
 * o null si no encuentra nada.
 */
async function buscarCancion(consulta) {
  try {
    const salida = await ejecutar('yt-dlp', [
      '--dump-single-json',
      '--no-playlist',
      '--skip-download',
      'ytsearch1:' + consulta,
    ], 90000);
    const info = JSON.parse(salida);
    return {
      titulo: info.title || 'Sin título',
      duracionSeg: info.duration || 0,
      url: info.webpage_url || '',
      autor: info.uploader || info.channel || '',
      vistas: info.view_count || 0,
    };
  } catch (e) {
    if (/No module|command not found|ENOENT/i.test(e.message)) {
      throw new Error('Falta yt-dlp. Instálalo en Termux con:\npkg install python -y\npip install yt-dlp');
    }
    return null;
  }
}

/**
 * Descarga el audio de una URL/búsqueda de YouTube y lo convierte a MP3
 * listo para enviar por WhatsApp como AUDIO normal guardable.
 * OJO: Ogg Opus es el formato de NOTA DE VOZ; aunque se quite ptt,
 * WhatsApp lo dibuja como nota de voz. Por eso aqui se usa MP3.
 * Devuelve { audio: Buffer, titulo, duracionSeg, url, autor }
 */

/** Respaldo gratuito: busca en Deezer (sin clave) y devuelve el preview de 30s. */
async function buscarEnDeezer(consulta) {
  try {
    const res = await fetch('https://api.deezer.com/search?q=' + encodeURIComponent(consulta), {
      headers: { 'User-Agent': 'WhatsAppBot/1.0' },
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const track = data.data && data.data[0];
    if (!track) return null;
    return {
      titulo: track.title,
      autor: track.artist && track.artist.name,
      duracionSeg: track.duration || 30,
      url: track.link || '',
      preview: track.preview || '',
    };
  } catch (_) { return null; }
}

/** Descarga el preview de Deezer como MP3 (respaldo si YouTube falla). */
async function descargarPreviewDeezer(consulta) {
  const track = await buscarEnDeezer(consulta);
  if (!track || !track.preview) throw new Error('Sin resultados en la fuente alterna');
  const res = await fetch(track.preview, { signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error('No se pudo descargar el preview');
  const mp3 = Buffer.from(await res.arrayBuffer());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-preview-'));
  try {
    // OJO: entrada y salida NO pueden ser el mismo archivo. FFmpeg no
    // puede sobrescribir el archivo que esta leyendo ("Invalid argument"
    // al abrir la salida en Termux). Antes ambos eran preview.mp3.
    const entrada = path.join(dir, 'entrada.mp3');
    const salida = path.join(dir, 'salida.mp3');
    fs.writeFileSync(entrada, mp3);
    await ejecutar('ffmpeg', ['-y', '-i', entrada, '-vn', '-ac', '2', '-ar', '44100', '-c:a', 'libmp3lame', '-b:a', '128k', salida], 90000);
    const audio = fs.readFileSync(salida);
    return { audio, titulo: track.titulo, autor: track.autor, duracionSeg: track.duracionSeg, url: track.url, esPreview: true };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
}

async function descargarCancion(consultaOUrl) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-musica-'));
  try {
    // 1) Primero buscamos para mostrar el título correcto
    let meta = null;
    try { meta = await buscarCancion(consultaOUrl); } catch (_) { meta = null; }

    const salidaPlantilla = path.join(dir, 'cancion.%(ext)s');
    try {
      await ejecutar('yt-dlp', [
        '-f', 'bestaudio/best',
        '-x',
        '--audio-format', 'mp3',
        '--audio-quality', '0',
        '--no-playlist',
        '--no-warnings',
        '-o', salidaPlantilla,
        consultaOUrl.startsWith('http') ? consultaOUrl : 'ytsearch1:' + consultaOUrl,
      ], 240000);
    } catch (eYt) {
      // YouTube bloquea descargas desde algunos servidores: respaldo gratuito Deezer (30s)
      console.error('⚠️ YouTube no disponible, usando fuente alterna:', eYt.message.slice(0, 120));
      return await descargarPreviewDeezer(consultaOUrl);
    }

    // yt-dlp con --audio-format mp3 deja .mp3
    const archivos = fs.readdirSync(dir).filter((f) => f.startsWith('cancion.'));
    if (!archivos.length) throw new Error('No se pudo descargar el audio');
    const archivo = archivos.sort((a, b) => fs.statSync(path.join(dir, b)).size - fs.statSync(path.join(dir, a)).size)[0];
    const ruta = path.join(dir, archivo);
    let audio = fs.readFileSync(ruta);

    // Si quedó muy pesado (>16 MB), lo comprimimos a MP3 96k
    if (audio.length > 16 * 1024 * 1024) {
      const liviano = path.join(dir, 'liviano.mp3');
      await ejecutar('ffmpeg', [
        '-y', '-i', ruta,
        '-vn', '-ac', '2', '-ar', '44100',
        '-c:a', 'libmp3lame', '-b:a', '96k',
        liviano,
      ], 120000);
      audio = fs.readFileSync(liviano);
    }

    return {
      audio,
      titulo: meta?.titulo || consultaOUrl,
      duracionSeg: meta?.duracionSeg || 0,
      url: meta?.url || '',
      autor: meta?.autor || '',
    };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
}

module.exports = { buscarCancion, descargarCancion, buscarEnDeezer, descargarPreviewDeezer };
