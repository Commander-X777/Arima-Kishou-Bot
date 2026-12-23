'use strict';
/**
 * lib/gacha.js — Personajes para el sistema gacha de waifus.
 * Imagen: Waifu.im (API pública gratuita) + respaldo Pollinations por nombre.
 */
const PERSONAJES = [
  { nombre: 'Arima Kishou', rareza: 'legendario', valor: 5000, prompt: 'Arima Kishou from Tokyo Ghoul, white hair, quinque sword, elegant anime style' },
  { nombre: 'Kuchiki Rukia', rareza: 'epico', valor: 1200, prompt: 'Rukia Kuchiki Bleach anime girl black hair kimono' },
  { nombre: 'Zero Two', rareza: 'legendario', valor: 4500, prompt: 'Zero Two Darling in the Franxx pink hair horns anime' },
  { nombre: 'Mikasa Ackerman', rareza: 'epico', valor: 1100, prompt: 'Mikasa Ackerman Attack on Titan anime girl scarf' },
  { nombre: 'Gojo Satoru', rareza: 'legendario', valor: 4800, prompt: 'Satoru Gojo Jujutsu Kaisen white hair blindfold anime' },
  { nombre: 'Nezuko Kamado', rareza: 'raro', valor: 500, prompt: 'Nezuko Kamado Demon Slayer pink kimono bamboo muzzle anime' },
  { nombre: 'Rem', rareza: 'raro', valor: 550, prompt: 'Rem Re Zero blue hair maid anime' },
  { nombre: 'Emilia', rareza: 'raro', valor: 520, prompt: 'Emilia Re Zero silver hair purple eyes anime' },
  { nombre: 'Asuna Yuuki', rareza: 'epico', valor: 1000, prompt: 'Asuna Yuuki Sword Art Online long orange hair anime' },
  { nombre: 'Hinata Hyuga', rareza: 'comun', valor: 150, prompt: 'Hinata Hyuga Naruto lavender eyes anime girl' },
  { nombre: 'Sakura Haruno', rareza: 'comun', valor: 140, prompt: 'Sakura Haruno Naruto pink hair anime girl' },
  { nombre: 'Nami', rareza: 'raro', valor: 480, prompt: 'Nami One Piece orange hair pirate anime' },
  { nombre: 'Robin Nico', rareza: 'epico', valor: 1050, prompt: 'Nico Robin One Piece black hair archaeologist anime' },
  { nombre: 'Luffy Monkey D.', rareza: 'legendario', valor: 4600, prompt: 'Monkey D Luffy One Piece straw hat anime captain' },
  { nombre: 'Zoro Roronoa', rareza: 'epico', valor: 1150, prompt: 'Roronoa Zoro One Piece green hair three swords anime' },
  { nombre: 'Tanjiro Kamado', rareza: 'raro', valor: 530, prompt: 'Tanjiro Kamado Demon Slayer checkered haori anime' },
  { nombre: 'Giyu Tomioka', rareza: 'epico', valor: 980, prompt: 'Giyu Tomioka Demon Slayer water hashira anime' },
  { nombre: 'Shinobu Kocho', rareza: 'raro', valor: 560, prompt: 'Shinobu Kocho Demon Slayer butterfly haori anime' },
  { nombre: 'Power', rareza: 'raro', valor: 490, prompt: 'Power Chainsaw Man blonde fiend anime girl' },
  { nombre: 'Makima', rareza: 'legendario', valor: 4700, prompt: 'Makima Chainsaw Man red hair suit anime woman' },
  { nombre: 'Denji', rareza: 'epico', valor: 1020, prompt: 'Denji Chainsaw Man chainsaw devil anime boy' },
  { nombre: 'Yuji Itadori', rareza: 'raro', valor: 510, prompt: 'Yuji Itadori Jujutsu Kaisen pink hair anime boy' },
  { nombre: 'Megumi Fushiguro', rareza: 'raro', valor: 500, prompt: 'Megumi Fushiguro Jujutsu Kaisen dark hair anime' },
  { nombre: 'Sukuna Ryomen', rareza: 'legendario', valor: 4900, prompt: 'Ryomen Sukuna Jujutsu Kaisen cursed king anime' },
  { nombre: 'Levi Ackerman', rareza: 'epico', valor: 1180, prompt: 'Levi Ackerman Attack on Titan captain anime' },
  { nombre: 'Eren Yeager', rareza: 'epico', valor: 1080, prompt: 'Eren Yeager Attack on Titan titan anime boy' },
  { nombre: 'Sailor Moon', rareza: 'raro', valor: 540, prompt: 'Sailor Moon Usagi Tsukino blonde twin tails anime' },
  { nombre: 'Naruto Uzumaki', rareza: 'epico', valor: 1120, prompt: 'Naruto Uzumaki blonde whiskers anime ninja' },
  { nombre: 'Sasuke Uchiha', rareza: 'epico', valor: 1090, prompt: 'Sasuke Uchiha black hair sharingan anime ninja' },
  { nombre: 'Kakashi Hatake', rareza: 'legendario', valor: 4400, prompt: 'Kakashi Hatake silver hair mask sharingan anime' },
  { nombre: 'Erza Scarlet', rareza: 'epico', valor: 1160, prompt: 'Erza Scarlet Fairy Tail red hair armor anime' },
  { nombre: 'Lucy Heartfilia', rareza: 'raro', valor: 470, prompt: 'Lucy Heartfilia Fairy Tail blonde mage anime' },
  { nombre: 'Natsu Dragneel', rareza: 'raro', valor: 500, prompt: 'Natsu Dragneel Fairy Tail pink hair dragon slayer anime' },
  { nombre: 'Goku Son', rareza: 'legendario', valor: 5000, prompt: 'Son Goku Dragon Ball super saiyan anime warrior' },
  { nombre: 'Vegeta', rareza: 'legendario', valor: 4800, prompt: 'Vegeta Dragon Ball prince saiyan anime' },
  { nombre: 'Bulma', rareza: 'raro', valor: 460, prompt: 'Bulma Dragon Ball blue hair genius anime' },
  { nombre: 'L Lawliet', rareza: 'epico', valor: 990, prompt: 'L Lawliet Death Note detective crouching anime' },
  { nombre: 'Light Yagami', rareza: 'epico', valor: 1010, prompt: 'Light Yagami Death Note holding notebook anime' },
  { nombre: 'Misa Amane', rareza: 'raro', valor: 520, prompt: 'Misa Amane Death Note blonde gothic anime girl' },
  { nombre: 'Hatsune Miku', rareza: 'raro', valor: 580, prompt: 'Hatsune Miku turquoise twin tails singer anime' },
  { nombre: 'Asuka Langley', rareza: 'raro', valor: 530, prompt: 'Asuka Langley Evangelion red plugsuit anime girl' },
  { nombre: 'Rei Ayanami', rareza: 'raro', valor: 510, prompt: 'Rei Ayanami Evangelion blue hair plugsuit anime' },
  { nombre: 'Misato Katsuragi', rareza: 'epico', valor: 970, prompt: 'Misato Katsuragi Evangelion purple hair anime woman' },
  { nombre: 'Kaneki Ken', rareza: 'legendario', valor: 4550, prompt: 'Ken Kaneki Tokyo Ghoul white hair eyepatch ghoul anime' },
  { nombre: 'Touka Kirishima', rareza: 'raro', valor: 500, prompt: 'Touka Kirishima Tokyo Ghoul purple hair anime girl' },
  { nombre: 'Asta', rareza: 'epico', valor: 1040, prompt: 'Asta Black Clover ash blonde anti magic sword anime' },
  { nombre: 'Yuno', rareza: 'raro', valor: 490, prompt: 'Yuno Black Clover wind magic prince anime' },
  { nombre: 'Noelle Silva', rareza: 'raro', valor: 480, prompt: 'Noelle Silva Black Clover water magic anime girl' },
  { nombre: 'Rimuru Tempest', rareza: 'legendario', valor: 4750, prompt: 'Rimuru Tempest slime demon lord anime' },
  { nombre: 'Shuna', rareza: 'comun', valor: 160, prompt: 'Shuna That Time I Got Reincarnated as a Slime ogre princess anime' },
];

const PESOS = { legendario: 3, epico: 12, raro: 30, comun: 55 };

function rollPersonaje() {
  const total = PERSONAJES.reduce((s, p) => s + (PESOS[p.rareza] || 1), 0);
  let r = Math.random() * total;
  for (const p of PERSONAJES) {
    r -= PESOS[p.rareza] || 1;
    if (r <= 0) return p;
  }
  return PERSONAJES[0];
}

const EMOJI_RAREZA = { legendario: '🌟 LEGENDARIO', epico: '🟣 ÉPICO', raro: '🔵 RARO', comun: '⚪ COMÚN' };

async function imagenWaifu(prompt) {
  // 1) Waifu.im (sin clave): imagen aleatoria SFW de anime
  try {
    const res = await fetch('https://api.waifu.im/search?is_nsfw=false', { signal: AbortSignal.timeout(15000) });
    if (res.ok) {
      const data = await res.json();
      const url = data.images && data.images[0] && data.images[0].url;
      if (url) {
        const r2 = await fetch(url, { signal: AbortSignal.timeout(20000) });
        if (r2.ok) return Buffer.from(await r2.arrayBuffer());
      }
    }
  } catch (_) {}
  // 2) Respaldo: Pollinations con el nombre del personaje
  try {
    const url = 'https://image.pollinations.ai/prompt/' + encodeURIComponent(prompt + ', anime style, vibrant') + '?width=512&height=512&nologo=true';
    const res = await fetch(url, { headers: { 'User-Agent': 'ArimaKishouBot/1.0' }, signal: AbortSignal.timeout(60000) });
    if (res.ok) return Buffer.from(await res.arrayBuffer());
  } catch (_) {}
  return null;
}

module.exports = { PERSONAJES, rollPersonaje, EMOJI_RAREZA, imagenWaifu };
