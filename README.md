![Arima Kishou - Bot de WhatsApp gratis](assets/banner-github.jpg)

# 🤖 Arima Kishou — Bot de WhatsApp gratuito

> **Soy Arima Kishou, el mejor bot de gestión del mundo y gratis**
>
> **By Joji Fan x Friends**

Bot completo de WhatsApp en español hecho con **Node.js + Baileys v7**, con emparejamiento por **código de 8 dígitos (sin QR)**, sesión guardada en `./session`, base de datos local en JSON (sin servidor externo), **multiprefijos**, stickers con audio, descargas, economía, gacha, anime, IA, moderación y mucho más.

Todo el texto, los menús y los comandos están en **español**.

**Este bot es 100% gratuito.** Clónalo, instálalo y úsalo donde quieras.

---

## 🚀 Arranque rápido en los 3 terminales

El mismo bot corre en **Termux**, **Cloud Shell** y **Docker**. Elige tu terminal:

| Terminal | Para actualizar | Para arrancar |
|---|---|---|
| **Termux** (Android) | `cd ~/Arima-Kishou-Bot && git pull && npm install` | `npm start` |
| **Cloud Shell** (Google/Azure) | `cd ~/Arima-Kishou-Bot && git pull && npm install` | `npm start` |
| **Docker** (24/7) | `git pull && docker compose up -d --build` | `docker compose logs -f` |

> - **No borres `session/`** en ningún terminal o tendrás que vincular de nuevo.
> - Tu archivo `.env` (claves IA) es local: en Termux/Cloud Shell lo lee el bot directo; en Docker lo lee con `env_file` (ver sección Docker). **Nunca se sube a GitHub.**
> - Si usas `start.sh`, el bot se reinicia solo si se cae: `bash start.sh`.

---

## ⚠️ IMPORTANTE: instala las dependencias ANTES de arrancar

Si no instalas las dependencias primero, el bot **fallará** (errores de `ffmpeg`, `convert`, `yt-dlp`, stickers que no se crean, canciones que no descargan, etc.).

### ✅ En Termux (Android) — copia y pega TODO en orden

```bash
pkg update -y
pkg upgrade -y
pkg install nodejs git ffmpeg imagemagick python -y
pip install yt-dlp
```

> - `nodejs` → ejecuta el bot
> - `git` → descarga el repositorio
> - `ffmpeg` → stickers, stickers con audio, vídeos y audios
> - `imagemagick` → stickers e imágenes (comando `convert`)
> - `python` + `yt-dlp` → descargas de YouTube, TikTok, Facebook, Instagram, Spotify (`.play`, `.tiktok`, `.mp3`, etc.)

### ✅ En Linux / Ubuntu / Debian

```bash
sudo apt update -y
sudo apt install -y nodejs npm git ffmpeg imagemagick python3 python3-pip
pip3 install yt-dlp
```

### ✅ En Cloud Shell (Google / Azure)

Ya trae `git`, `node` y `python`. Instala `yt-dlp` con `pip install --user yt-dlp` y `ffmpeg` en `~/.local/bin` (pasos completos en la sección **Cloud Shell** abajo).

### ✅ En la nube (Docker)

El `Dockerfile` ya instala `ffmpeg` e `imagemagick` automáticamente. Solo faltaría `yt-dlp` si quieres descargas:

```bash
pip install yt-dlp
```

---

## 📱 Instalación en Termux (Android) — paso a paso

### 1. Instala las dependencias (obligatorio, ver arriba)

```bash
pkg update -y
pkg upgrade -y
pkg install nodejs git ffmpeg imagemagick python -y
pip install yt-dlp
```

### 2. Descarga el bot

```bash
git clone https://github.com/Commander-X777/Arima-Kishou-Bot.git
cd Arima-Kishou-Bot
```

### 3. Instala las dependencias de Node.js

```bash
npm install
```

### 4. (Opcional) Personaliza el bot

Edita `config.js` con tu nombre de bot, dueño, prefijos e imágenes:

```bash
nano config.js
```

El bot ya viene personalizado como **Arima Kishou** con crédito **By Joji Fan x Friends**, imagen de menú en `assets/menu.jpg` y vídeo de bienvenida en `assets/bienvenida.mp4`. Si quieres cambiarlos, reemplaza esos archivos o cambia las rutas en `config.js`.

> **Creador fijo:** el bot siempre muestra **Arima Kishou** y **By Joji Fan x Friends** en el menú, la presentación, `.infobot`, los stickers (pack/autor) y la IA. Esa identidad está fijada en el código (`index.js`, `lib/sticker.js`, `lib/ia.js`) y **no se puede quitar ni cambiar** editando `config.js` ni con comandos como `.setbotname` o `.setmeta`. Si quieres cambiar la foto o el vídeo, reemplaza los archivos de `assets/` o las rutas en `config.js`, pero el crédito del creador permanece.

### 5. Arranca el bot

```bash
npm start
```

La primera vez te pedirá el **número de WhatsApp** del bot (con código de país, sin `+`, ejemplo: `5215512345678`).

Te mostrará un **código de 8 dígitos** (ej: `1234-5678`). Úsalo así:

1. En tu teléfono: **WhatsApp → ⋮ → Dispositivos vinculados → Vincular un dispositivo → Vincular con número de teléfono**
2. Escribe el código de 8 dígitos.
3. ¡Listo! La sesión queda guardada en `./session` y no volverás a vincular.

### 6. Déjalo corriendo (opcional, recomendado)

```bash
termux-wake-lock
nohup bash start.sh > bot.log 2>&1 &
```

- Ver logs: `tail -f bot.log`
- Detenerlo: cerrar la sesión de Termux o matar el proceso de Node.js

> ⚠️ En Android evita que el sistema mate Termux: **Ajustes → Batería → Termux → Sin restricciones**. Mantén el cargador conectado si puedes.

### 7. Actualizar el bot cuando salgan mejoras

```bash
cd ~/Arima-Kishou-Bot
git pull
npm install
npm start
```

> **No borres la carpeta `session/`** o tendrás que vincular de nuevo.

---

## ☁️ Instalación en Linux

```bash
sudo apt update -y
sudo apt install -y nodejs npm git ffmpeg imagemagick python3 python3-pip
pip3 install yt-dlp
git clone https://github.com/Commander-X777/Arima-Kishou-Bot.git
cd Arima-Kishou-Bot
npm install
npm start
```

## ☁️ Instalación en Cloud Shell (Google Cloud Shell y Azure Cloud Shell)

Cloud Shell ya trae `git`, `node` y `python`, pero **no deja usar `sudo apt` libremente**. Por eso las dependencias del sistema (`ffmpeg`, `imagemagick`, `yt-dlp`) se instalan con `pip`/`npm` dentro de tu usuario. Sigue estos pasos en la terminal de Cloud Shell:

### Google Cloud Shell (shell.cloud.google.com)

```bash
# 1) Dependencias (sin sudo, en tu usuario)
pip install --user yt-dlp
mkdir -p ~/.local/bin
curl -fsSL https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-amd64-static.tar.xz -o /tmp/ffmpeg.tar.xz
tar -xf /tmp/ffmpeg.tar.xz -C /tmp
cp /tmp/ffmpeg-*-amd64-static/ffmpeg /tmp/ffmpeg-*-amd64-static/ffprobe ~/.local/bin/
export PATH="$HOME/.local/bin:$PATH"

# 2) Descarga e instala el bot
git clone https://github.com/Commander-X777/Arima-Kishou-Bot.git
cd Arima-Kishou-Bot
npm install
npm start
```

### Azure Cloud Shell (portal.azure.com → Cloud Shell → Bash)

```bash
pip install --user yt-dlp
mkdir -p ~/.local/bin
curl -fsSL https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-amd64-static.tar.xz -o /tmp/ffmpeg.tar.xz
tar -xf /tmp/ffmpeg.tar.xz -C /tmp
cp /tmp/ffmpeg-*-amd64-static/ffmpeg /tmp/ffmpeg-*-amd64-static/ffprobe ~/.local/bin/
export PATH="$HOME/.local/bin:$PATH"
git clone https://github.com/Commander-X777/Arima-Kishou-Bot.git
cd Arima-Kishou-Bot
npm install
npm start
```

> - `imagemagick` (`convert`) puede no estar disponible en Cloud Shell: los stickers básicos funcionan con `ffmpeg`; si un comando de imagen falla, instala ImageMagick en un VPS/Termux.
> - **Ojo con la sesión:** Cloud Shell cierra la terminal tras ~20 min de inactividad y al cerrar la pestaña. Para que el bot no se caiga, déjalo en segundo plano:
>
> ```bash
> nohup bash start.sh > bot.log 2>&1 &
> tail -f bot.log
> ```
>
> Para 24/7 de verdad usa Termux con el teléfono encendido o un VPS/Docker (sección siguiente).

## 🐳 Despliegue con Docker (servidor 24/7)

El bot incluye un `Dockerfile` listo para producción y un `docker-compose.yml` para levantarlo en un solo comando. La imagen ya trae todo instalado: **Node.js 22, ffmpeg, ImageMagick, Python y yt-dlp** (no necesitas instalar dependencias del sistema a mano).

**Requisitos:** un servidor/VPS con Docker, o cualquier plataforma que ejecute Docker (Railway, Render, Fly.io, Hetzner, DigitalOcean…).

### Opción A — Docker Compose (recomendado)

```bash
git clone https://github.com/Commander-X777/Arima-Kishou-Bot.git
cd Arima-Kishou-Bot
docker compose up -d --build
docker compose logs -f
```

La primera vez verás en los logs el **código de 8 dígitos**. Vínculalo desde tu teléfono: **WhatsApp → ⋮ → Dispositivos vinculados → Vincular un dispositivo → Vincular con número de teléfono**.

Para detenerlo (la sesión se conserva):

```bash
docker compose down
```

Para actualizarlo:

```bash
git pull
docker compose up -d --build
```

### Opción B — Docker directo

```bash
git clone https://github.com/Commander-X777/Arima-Kishou-Bot.git
cd Arima-Kishou-Bot
docker build -t arima-kishou .
docker run -d --name arima-kishou --restart unless-stopped \
  -v $(pwd)/session:/app/session \
  -v $(pwd)/data:/app/data \
  -e BOT_NUMBER=5215512345678 \
  arima-kishou
docker logs -f arima-kishou
```

> - `BOT_NUMBER` es opcional: solo sirve para pedir el código de vinculación sin teclear el número. Puedes quitarlo después de vincular.
> - El bot **no expone ningún puerto**: no necesita abrir firewall ni configurar dominios, solo se conecta saliente a WhatsApp.

### ⚠️ Persistencia (muy importante)

La vinculación de WhatsApp vive en `/app/session` y la base de datos en `/app/data`. **Monta siempre esos volúmenes** (ya vienen en el `docker-compose.yml`). Sin ellos, cada reinicio del contenedor pedirá volver a vincular el número.

**No borres `session/`** o tendrás que vincular de nuevo.

### Comandos útiles de Docker

```bash
docker logs -f arima-kishou        # ver logs en vivo (código de vinculación)
docker restart arima-kishou        # reiniciar el bot
docker ps                          # ver contenedores corriendo
docker compose down                # detener todo (conserva sesión y datos)
docker image prune -f              # limpiar imágenes viejas
```

### Plataformas con `Dockerfile` automático

En **Railway / Render / Fly.io** basta con subir este repositorio y detectar el `Dockerfile`. Solo recuerda montar un **volumen persistente** en `/app/session` y otro en `/app/data` (en Railway: *Settings → Volumes*).

---


## 📁 Archivos del proyecto

| Archivo | Para qué sirve |
|---|---|
| `index.js` | Código principal del bot (conexión + todos los comandos) |
| `config.js` | **Personalización**: nombre, dueño, prefijos, imágenes, vídeo, créditos, tienda… |
| `lib/db.js` | Base de datos local (`./data/db.json`) |
| `lib/utils.js` | Utilidades (JIDs, enlaces, fechas, imágenes) |
| `lib/anime.js` | GIFs/reacciones anime (categoría ANIME) |
| `lib/descargas.js` | Descargas y búsquedas (YouTube, TikTok, Pinterest, Wikipedia…) |
| `lib/gacha.js` | Sistema gacha de personajes (roll, rarezas, imágenes) |
| `lib/ia.js` | Chat IA gratis (Pollinations) / OpenAI opcional |
| `lib/image.js` | Generación de imágenes con IA (`.img`, `.nano`) |
| `lib/sticker.js` | Stickers con/sin audio (ffmpeg/ImageMagick) |
| `package.json` | Dependencias (`@whiskeysockets/baileys` v7, `pino`, `dotenv`) |
| `Dockerfile` | Imagen Docker 24/7 (Node 22 + ffmpeg + ImageMagick + yt-dlp) |
| `docker-compose.yml` | Despliegue 24/7 con `docker compose up -d --build` |
| `.dockerignore` | Excluye `session/`, `node_modules/` y `.env` del build |
| `start.sh` | Arranque con auto-reinicio (Termux/Linux) |
| `assets/menu.jpg` | Imagen que aparece en el menú |
| `assets/bienvenida.mp4` | Vídeo que manda el bot al entrar a un grupo como admin |

---

## ⚙️ Personalización rápida (`config.js`)

Abre `config.js` y cambia lo que quieras. Luego reinicia el bot.

- `botName`, `ownerName`, `creatorCredit`, `presentationText` — **identidad fija, no editable**: aunque cambies estos valores en `config.js`, `index.js` los fuerza siempre a **Arima Kishou / Joji Fan x Friends / By Joji Fan x Friends**. El creador no se puede quitar por comandos (`.setbotname` solo cambia el nombre de perfil de WhatsApp) ni editando la configuración.
- `ownerNumber` — número del dueño **solo dígitos con código de país**, ej: `'5215512345678'`. Déjalo vacío `''` si no quieres fijarlo.
- `prefixes` — **multiprefijos**: `['.', '/', '!', '#', '$', '%', '&', '*', '-', '+']`. El bot responde a cualquiera.
- `menuImage` / `welcomeImage` — ruta local (`'./assets/menu.jpg'`) o URL (`'https://...'`)
- `welcomeVideo` — vídeo de presentación al entrar a un grupo (`'./assets/bienvenida.mp4'`)
- `startingCredits`, `dailyReward`, tiempos de ruleta/spam, `shop` (tienda)… todo editable.

---

## 🎮 Comandos

**Multiprefijos:** puedes usar `.` `/` `!` `#` `$` `%` `&` `*` `-` `+` delante de cualquier comando. Ejemplo: `.menu`, `/menu`, `!menu` funcionan igual.

Escribe **`.menu`** para ver el menú completo dentro de WhatsApp.

### 🎌 ANIME
`.hug .kiss .pat .slap .punch .bite .dance .cry .laugh .angry .sad .happy .blush .wave .wink .kill .bully .cuddle .snuggle .love .shy .sleep .eat .run .scared .bored .clap .coffee .sing .tickle .scream .push .jump .stare .comfort .blowkiss .kisscheek .highfive .handhold .bonk .lick`
Alias en español: `/morder /triste /feliz /amor /timido /comer /correr /aburrido /cafe /beso`
Uso: `.hug @usuario` → manda el GIF anime con la frase.

### ⬇️ DESCARGAS
`.tiktok/.tt .facebook/.fb .instagram/.ig/.reel` (pega el link → descarga el vídeo), `.play/.cancion` (canción → audio), `.play2/.mp4` (vídeo), `.mp3` (link → audio), `.spotify/.sp` (link de canción → audio), `.buscar` (busca música sin descargar)

### 💰 ECONOMÍA
`.balance/.bal .daily/.diario .work/.w .steal/.rob/.robar .slot .ruleta/.rt .coinflip/.cf .ppt .fish/.pescar .hunt/.cazar .mine/.minar .crime .pay .deposit/.dep .withdraw .baltop .cooldowns .math`

### 🎴 GACHA
`.roll/.rw .claim/.c .harem/.miswaifus .sell/.vender .trade/.cambiar .givechar/.regalar .winfo/.charinfo .wimage/.charimage .vote/.votar .waifusboard/.topwaifus .ginfo`
Personajes incl. **Arima Kishou 🌟** · Rarezas: común / raro / épico / legendario

### 👥 GRUPO
`.promote .demote .warn .warns .delwarn .mute .unmute .mutelist .kick .tag .hidetag .groupinfo .topmensajes .clear .welcome .goodbye .antilink .adminonly .economy .gacha .setwelcome .setbye .setgpname .setgpdesc .closet .open`
Clásicos: `.fantasmas .kickfantasmas .actividad .todos`

### 🤖 IA
`.ia [pregunta] .chatgpt .nano [descripción]` (imagen IA) · `.img [descripción]`

### ℹ️ INFO
`.menu .allmenu .help .ping .infobot .info .status .report .video` (vídeo de presentación)

### 👤 PERFIL
`.profile/.perfil .level/.lvl .count/.mensajes .marry .divorce .setdescription/.setdesc .setbirth .setgenre`

### 🔎 BÚSQUEDA
`.pinterest/.pin .imagen/.img .ytsearch/.search .tiktoksearch/.ttsearch .wikipedia/.wiki .apk`

### 🔌 SOCKETS (sub-bots)
`.code .qr .bots/.sockets .join/.unir .setbotname/.setname .setbanner/.setmenubanner .setpfp/.setimage .leave .logout .reload`

### 🏷️ STICKERS
`.sticker/.s` (con audio si es vídeo 🎵) `.toimg/.toimage .setmeta .newpack .addsticker .packlist .getpack/.pack .delsticker`

### 🛠️ UTILIDADES
`.hd/.upscale .getpic/.pfp .tourl .grupo .creditos .tienda .comprar`

---

## 🎨 Imágenes con IA (`.img` / `.nano`)

Por defecto usa **Pollinations** — **gratis y sin clave**. No tienes que hacer nada.

Si quieres usar **OpenAI** (de pago):
1. Consigue una clave en https://platform.openai.com/api-keys
2. Pégala en `config.js` → `openAiApiKey: 'sk-...'` **o** crea el archivo `.env` con `OPENAI_API_KEY=sk-...` (copia `.env.example`).
3. En `config.js` pon `imageProvider: 'openai'`.

---

## 🤖 Chat con IA (`.ia`) — token gratis recomendado

> ⚠️ **Honestidad primero:** ninguna IA es gratis ilimitada. Todos los planes gratuitos tienen límites por minuto/día y los proveedores pueden cambiarlos. Lo que sigue es lo que hay hoy (verificado):
>
> | Proveedor | Gratis real | Límite gratis | Necesita |
> |---|---|---|---|
> | **Groq** | ✅ Sí, sin tarjeta | ~30 req/min · ~1000 req/día por modelo | Tu clave gratuita |
> | **LLM7** | ✅ Sí, con token | ~40 req/min con token (~10/min anónimo) | Token gratuito |
> | **Pollinations** | ✅ Sí, anónimo | 1 respuesta cada ~45 s por red | Nada (o tu clave para quitar el límite) |
> | OpenAI | ❌ De pago | — | Clave de pago |

El comando `.ia` funciona sin clave (el bot prueba solo **Groq → OpenAI → LLM7 → Pollinations**, según tengas clave), pero sin clave propia responde más lento y se topa con los límites. Para uso normal en grupo, la opción recomendada es **Groq gratis**.

Genera **tu propia clave gratis** (tú la creas, tú la guardas — **nunca la pegues en chats ni la subas a GitHub**):

**Opción A — Groq (gratis, sin tarjeta) ⭐ recomendada:**
1. Entra a https://console.groq.com/keys y crea tu cuenta con tu correo (no pide tarjeta).
2. Genera una clave y cópiala.
3. En Termux pégala **solo en tu bot**:
   ```bash
   cd ~/Arima-Kishou-Bot
   cp .env.example .env
   nano .env   # pega tu clave en GROQ_API_KEY=
   ```
4. Reinicia el bot (`Ctrl+C` y `npm start`).

**Opción B — LLM7 (token gratis):**
1. Entra a https://dash.llm7.io/#/api-keys , crea tu cuenta y genera un token.
2. Pégalo en tu `.env` → `LLM7_API_KEY=tu-token` y reinicia.

**Opción C — Pollinations (gratis):**
1. Entra a https://enter.pollinations.ai/keys y genera un token.
2. Pégalo en tu `.env` → `POLLINATIONS_API_KEY=tu-token` y reinicia.

> ⚠️ Si alguien te pide tu clave por chat, no la compartas: es como una contraseña. Solo va dentro de tu archivo `.env` en Termux. Y si algún día un proveedor te empieza a cobrar, simplemente quita su clave del `.env` — el bot seguirá con los demás.

---

## 🔧 Soluciones rápidas

- **“El código no llega / caduca”**: pide un código nuevo reiniciando el bot y úsalo enseguida (caduca rápido).
- **“loggedOut”**: borra la carpeta `./session` y vuelve a vincular.
- **El bot no responde en un grupo**: asegúrate de que sea **admin** del grupo.
- **`.sticker` / `.play` / descargas fallan**: instala las dependencias de arriba (`ffmpeg`, `imagemagick`, `python`, `yt-dlp`).
- **`.menu` no muestra comandos nuevos**: actualiza con `git pull` y reinicia.
- **Cambiaste algo en `config.js` y no se aplica**: reinicia el bot (`Ctrl+C` y `npm start`).
- **El vídeo de bienvenida no sale**: el bot lo manda al entrar a un grupo como admin, al hacerlo admin, o con el comando `.video`.

---

Hecho con ❤️ usando [Baileys](https://github.com/WhiskeySockets/Baileys) v7 · **By Joji Fan x Friends**
