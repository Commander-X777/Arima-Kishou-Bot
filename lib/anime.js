'use strict';
/**
 * lib/anime.js — Reacciones anime (abrazos, besos, etc.) con GIFs.
 * Fuente gratuita sin clave: https://nekos.best/api/v2 (devuelve {results:[{url, anime_name}]})
 * Si la API falla, el bot envía solo el texto de la acción.
 */

// comando -> [endpoint nekos.best, frase con {a}=autor {b}=objetivo]
const ACCIONES = {
  hug: ['hug', '🤗 {a} abrazó a {b}'],
  kiss: ['kiss', '💋 {a} besó a {b}'],
  pat: ['pat', '🐾 {a} acarició a {b}'],
  slap: ['slap', '🖐️ {a} abofeteó a {b}'],
  punch: ['punch', '👊 {a} golpeó a {b}'],
  bite: ['bite', '🦷 {a} mordió a {b}'],
  dance: ['dance', '💃 {a} está bailando'],
  cry: ['cry', '😭 {a} está llorando'],
  laugh: ['laugh', '😂 {a} se está riendo'],
  angry: ['angry', '😤 {a} está enojado/a'],
  sad: ['sad', '😢 {a} está triste'],
  happy: ['happy', '😊 {a} está feliz'],
  blush: ['blush', '😳 {a} se sonrojó'],
  wave: ['wave', '👋 {a} saludó'],
  wink: ['wink', '😉 {a} guiñó un ojo'],
  kill: ['kill', '💀 {a} eliminó a {b}'],
  bully: ['bully', '😈 {a} está acosando a {b}'],
  cuddle: ['cuddle', '🥰 {a} acurrucó a {b}'],
  snuggle: ['snuggle', '🤗 {a} se acurrucó con {b}'],
  love: ['love', '❤️ {a} ama a {b}'],
  shy: ['shy', '🙈 {a} está tímido/a'],
  sleep: ['sleep', '😴 {a} se durmió'],
  eat: ['eat', '🍰 {a} está comiendo'],
  run: ['run', '🏃 {a} está corriendo'],
  scared: ['scared', '😱 {a} está asustado/a'],
  bored: ['bored', '🥱 {a} está aburrido/a'],
  clap: ['clap', '👏 {a} está aplaudiendo'],
  coffee: ['coffee', '☕ {a} está tomando café'],
  sing: ['sing', '🎤 {a} está cantando'],
  tickle: ['tickle', '🤣 {a} le hizo cosquillas a {b}'],
  scream: ['scream', '😱 {a} gritó'],
  push: ['push', '🫸 {a} empujó a {b}'],
  jump: ['jump', '🦘 {a} saltó'],
  stare: ['stare', '👀 {a} está mirando fijo'],
  comfort: ['comfort', '🫂 {a} consoló a {b}'],
  blowkiss: ['blowkiss', '😘 {a} mandó un beso volado a {b}'],
  kisscheek: ['kisscheek', '😗 {a} besó la mejilla de {b}'],
  highfive: ['highfive', '🙌 {a} chocó los cinco con {b}'],
  handhold: ['handhold', '🤝 {a} tomó la mano de {b}'],
  bonk: ['bonk', '🔨 {a} le dio un bonk a {b}'],
  lick: ['lick', '👅 {a} lamió a {b}'],
};

async function gifDeAccion(accion) {
  const def = ACCIONES[accion];
  if (!def) return null;
  try {
    const res = await fetch(`https://nekos.best/api/v2/${def[0]}`, {
      headers: { 'User-Agent': 'ArimaKishouBot/1.0' },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const url = data.results && data.results[0] && data.results[0].url;
    if (!url) return null;
    const r2 = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!r2.ok) return null;
    return Buffer.from(await r2.arrayBuffer());
  } catch (_) {
    return null;
  }
}

module.exports = { ACCIONES, gifDeAccion };
