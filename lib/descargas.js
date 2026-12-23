'use strict';
/**
 * lib/descargas.js — Descargas y búsquedas con yt-dlp + fuentes públicas.
 * TikTok/Instagram/Facebook/Spotify/MP4: yt-dlp (pip install yt-dlp)
 * Pinterest/Wikipedia: APIs públicas gratuitas sin clave.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

function ejecutar(cmd, args, timeoutMs = 240000) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const detalle = (stderr || err.message || '').toString().split('\n').slice(-3).join(' ').trim();
        reject(new Error(detalle || err.message));
      } else resolve(stdout);
    });
  });
}

async function descargarMedia(url, tipo = 'video') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-dl-'));
  try {
    const plantilla = path.join(dir, 'media.%(ext)s');
    const args = ['-f', tipo === 'audio' ? 'bestaudio/best' : 'best[height<=720]/best', '--no-playlist', '--no-warnings', '-o', plantilla];
    // MP3 (no Opus): Opus es formato de nota de voz en WhatsApp.
    if (tipo === 'audio') args.push('-x', '--audio-format', 'mp3', '--audio-quality', '0');
    args.push(url);
    await ejecutar('yt-dlp', args);
    const archivos = fs.readdirSync(dir).filter((f) => f.startsWith('media.'));
    if (!archivos.length) throw new Error('No se encontró ningún archivo para descargar');
    const archivo = archivos.sort((a, b) => fs.statSync(path.join(dir, b)).size - fs.statSync(path.join(dir, a)).size)[0];
    const ruta = path.join(dir, archivo);
    let buffer = fs.readFileSync(ruta);
    // WhatsApp acepta audios de aprox. 16 MB; videos de aprox. 64 MB por mensaje del bot
    const limite = tipo === 'audio' ? 16 * 1024 * 1024 : 64 * 1024 * 1024;
    if (buffer.length > limite && tipo === 'audio') {
      const liviano = path.join(dir, 'liviano.mp3');
      await ejecutar('ffmpeg', ['-y', '-i', ruta, '-vn', '-ac', '2', '-ar', '44100', '-c:a', 'libmp3lame', '-b:a', '96k', liviano], 120000);
      buffer = fs.readFileSync(liviano);
    }
    return { buffer, ext: tipo === 'audio' ? 'mp3' : (path.extname(archivo).slice(1) || 'mp4') };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
}

async function buscarPinterest(consulta, cantidad = 5) {
  // Fuente pública sin clave (i.pinimg.com vía scraping ligero de resultados)
  const url = 'https://www.pinterest.com/search/pins/?q=' + encodeURIComponent(consulta);
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36' },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error('Pinterest respondió ' + res.status);
  const html = await res.text();
  const urls = [...html.matchAll(/https:\/\/i\.pinimg\.com\/[^"'\s\\]+?\.(?:jpg|jpeg|png)/g)].map((m) => m[0]);
  const unicas = [...new Set(urls)].filter((u) => u.includes('/736x/') || u.includes('/564x/') || u.includes('/originals/'));
  return (unicas.length ? unicas : [...new Set(urls)]).slice(0, cantidad);
}

async function buscarWikipedia(consulta) {
  const url = 'https://es.wikipedia.org/w/api.php?action=query&format=json&prop=extracts|pageimages&exintro=1&explaintext=1&pithumbsize=500&generator=search&gsrsearch=' + encodeURIComponent(consulta) + '&gsrlimit=1';
  const res = await fetch(url, { headers: { 'User-Agent': 'ArimaKishouBot/1.0' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error('Wikipedia respondió ' + res.status);
  const data = await res.json();
  const pages = data.query && data.query.pages;
  if (!pages) return null;
  const page = Object.values(pages)[0];
  if (!page) return null;
  return {
    titulo: page.title,
    extracto: (page.extract || '').slice(0, 1500),
    imagen: page.thumbnail && page.thumbnail.source,
    url: 'https://es.wikipedia.org/wiki/' + encodeURIComponent(page.title.replace(/ /g, '_')),
  };
}

async function buscarVideos(consulta, cantidad = 5) {
  const salida = await ejecutar('yt-dlp', ['--dump-single-json', '--flat-playlist', '--playlist-end', String(cantidad), 'ytsearch' + cantidad + ':' + consulta], 120000);
  const data = JSON.parse(salida);
  const entries = data.entries || [];
  return entries.map((e) => ({
    titulo: e.title || 'Sin título',
    duracion: e.duration || 0,
    url: e.url && e.url.startsWith('http') ? e.url : 'https://www.youtube.com/watch?v=' + e.id,
    autor: e.uploader || e.channel || '',
  }));
}

async function buscarTikTok(consulta, cantidad = 5) {
  const salida = await ejecutar('yt-dlp', ['--dump-single-json', '--flat-playlist', '--playlist-end', String(cantidad), 'tiktoksearch' + cantidad + ':' + consulta], 120000);
  const data = JSON.parse(salida);
  const entries = data.entries || [];
  return entries.map((e) => ({
    titulo: e.title || 'Sin título',
    url: e.webpage_url || e.url || '',
    autor: e.uploader || e.creator || '',
    vistas: e.view_count || 0,
  }));
}

module.exports = { descargarMedia, buscarPinterest, buscarWikipedia, buscarVideos, buscarTikTok };
