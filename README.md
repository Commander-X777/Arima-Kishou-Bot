# 🤖 MiBot — Bot de WhatsApp en español (Baileys v7)

Bot completo y funcional para WhatsApp, con **emparejamiento por código de 8 dígitos (sin QR)**, sesión guardada en `./session`, base de datos local en JSON (sin servidor externo), créditos, ruleta, tienda, anti-spam, anti-links, detección de fantasmas, stickers e imágenes con IA.

Todo el texto, menús y comandos están en **español**.

---

## 📁 Archivos del proyecto

| Archivo | Para qué sirve |
|---|---|
| `index.js` | Código principal del bot (conexión + todos los comandos) |
| `config.js` | **Personalización**: nombre del bot, dueño, prefijo, imágenes, créditos, tienda… |
| `lib/db.js` | Base de datos local (`./data/db.json`) |
| `lib/utils.js` | Utilidades (JIDs, enlaces, fechas, imágenes) |
| `lib/image.js` | Generación de imágenes con IA (`.img`) |
| `lib/sticker.js` | Conversión a sticker (`.sticker`) con ffmpeg/ImageMagick |
| `package.json` | Dependencias (`@whiskeysockets/baileys` v7 estable, `pino`, `dotenv`) |
| `Dockerfile` | Imagen lista para la nube 24/7 |
| `start.sh` | Arranque con auto-reinicio (Termux/Linux) |
| `.env.example` | Plantilla de variables de entorno (opcional) |
| `assets/` | Pon aquí `menu.jpg` (imagen del menú y bienvenida) |

---

## ⚙️ Personalización rápida (`config.js`)

Abre `config.js` y cambia lo que quieras. Luego reinicia el bot.

- `botName` — nombre del bot (ej: `'MiBot'`)
- `ownerName` — nombre del dueño que aparece en el menú
- `ownerNumber` — número del dueño **solo dígitos con código de país**, ej: `'5215512345678'`. Déjalo vacío `''` si no quieres fijarlo.
- `botTheme` — personaje/temática (aparece en el menú)
- `prefix` — prefijo de comandos (por defecto `'.'`)
- `menuImage` / `welcomeImage` — ruta local (`'./assets/menu.jpg'`) o URL (`'https://...'`). Si el archivo no existe, el bot envía el texto sin imagen.
- `startingCredits`, `dailyReward`, tiempos de ruleta/spam, `shop` (tienda)… todo editable.

> 💡 **Imagen del menú:** pon tu imagen en `assets/menu.jpg` (o cambia la ruta en `config.js`).

---

## 📱 Instalación en Termux (Android)

1. Instala **Termux** desde F-Droid o Google Play.
2. Abre Termux y ejecuta:

```bash
pkg update -y
pkg upgrade -y
pkg install nodejs ffmpeg imagemagick git -y
```

3. Descarga/copia esta carpeta del bot en Termux (ej: descomprime el ZIP en `~/whatsapp-bot`), entra en la carpeta y instala dependencias:

```bash
cd ~/whatsapp-bot
npm install
```

4. (Opcional) Edita `config.js` con tu nombre de bot, dueño y prefijo:

```bash
nano config.js
```

5. Pon tu imagen de menú (opcional):

```bash
cp /sdcard/Download/mi-foto.jpg ./assets/menu.jpg
```

6. Arranca el bot:

```bash
npm start
```

   - La primera vez te pedirá el **número de WhatsApp** del bot (con código de país, sin `+`).
   - Te mostrará un **código de 8 dígitos** (ej: `1234-5678`).
   - En tu teléfono: **WhatsApp → Ajustes (o ⋮) → Dispositivos vinculados → Vincular un dispositivo → Vincular con número de teléfono** → escribe el código.
   - ¡Listo! La sesión queda guardada en `./session` y no volverás a vincular.

7. Para que se reinicie solo si se cae, usa el script:

```bash
bash start.sh
```

8. **Dejarlo corriendo en segundo plano** (para que siga aunque cierres Termux):

```bash
termux-wake-lock
nohup bash start.sh > bot.log 2>&1 &
```

Para ver los logs: `tail -f bot.log` · Para detenerlo: `pkill -f index.js`

> ⚠️ En Android, evita que el sistema mate Termux: Ajustes → Batería → Termux → Sin restricciones. Mantén el cargador conectado si puedes.

---

## ☁️ Instalación en la nube 24/7 (Docker)

Requisitos: un servidor/VPS con Docker, o cualquier plataforma que ejecute Docker (Railway, Render, Fly.io, Hetzner, DigitalOcean…).

1. Sube esta carpeta a tu servidor (o clónala desde tu repo).

2. **Persiste la sesión y la base de datos** (¡muy importante!): crea un volumen o carpeta en el servidor y enlázala a `/app/session` y `/app/data`. Sin esto, cada reinicio te pediría volver a vincular.

3. Construye y arranca:

```bash
docker build -t mi-bot .
docker run -d --name mi-bot \
  --restart unless-stopped \
  -v $(pwd)/session:/app/session \
  -v $(pwd)/data:/app/data \
  mi-bot
```

4. Mira los logs para obtener el **código de emparejamiento** la primera vez:

```bash
docker logs -f mi-bot
```

Escribe el código en tu teléfono (WhatsApp → Dispositivos vinculados → Vincular con número de teléfono). Como el contenedor no tiene teclado interactivo, puedes pasar el número por variable de entorno en el primer arranque:

```bash
docker run -d --name mi-bot --restart unless-stopped \
  -e BOT_NUMBER=5215512345678 \
  -v $(pwd)/session:/app/session \
  -v $(pwd)/data:/app/data \
  mi-bot
```

(Déjala puesta o quítala después; no molesta.)

5. Si tu plataforma (Railway/Render/Fly) usa un `Dockerfile`, solo sube el proyecto y configura el volumen/persistencia de `session/` y `data/`. En Railway: Settings → Volumes → monta `./session` y `./data`.

---

## 🎮 Comandos

Prefijo por defecto: `.` (cámbialo en `config.js`).

| Comando | Qué hace |
|---|---|
| `.menu` | Menú completo con imagen |
| `.ping` | Velocidad del bot |
| `.grupo` | Información del grupo |
| `.fantasmas` | Miembros que nunca escriben o llevan mucho tiempo sin escribir |
| `.kickfantasmas` | Solo admins. Expulsa fantasmas **pidiendo confirmación** (`sí`/`no`). Nunca expulsa admins ni al dueño |
| `.actividad` | Más activos y menos activos del grupo |
| `.mute @usuario` | Silencia a un usuario (sus mensajes se borran) |
| `.unmute @usuario` | Quita el silencio |
| `.kick @usuario` | Expulsa a un usuario (solo admins) |
| `.todos` | Menciona a todos los miembros |
| `.ruleta [cantidad]` | Ruleta visual para ganar/perder créditos (con tiempo de espera) |
| `.creditos` | Ver tus créditos e insignias |
| `.tienda` | Tienda de objetos |
| `.comprar [número]` | Comprar en la tienda |
| `.diario` | Recompensa diaria de créditos |
| `.img [descripción]` | Genera una imagen con IA |
| `.img` *(respondiendo a un mensaje)* | Genera la imagen usando el texto del mensaje respondido |
| `.sticker` *(respondiendo a una imagen/video)* | Convierte la imagen/video en sticker |
| `.antilink on` / `.antilink off` | Activa/desactiva anti-links por grupo (solo admins) |

### 💰 Créditos y ruleta
- Cada usuario empieza con **100 créditos**.
- Ganas créditos por escribir en el grupo, con `.diario` y con `.ruleta`.
- La ruleta es visual, con emojis, y tiene tiempo de espera entre usos.
- Los créditos se guardan aunque el bot se reinicie (`data/db.json`).

### 🛡️ Anti-spam
- Si un usuario manda **5 mensajes repetidos o muy seguidos**, el bot le borra los mensajes y lo **silencia 5 minutos**, avisando en el grupo: *“@usuario fue silenciado 5 minutos por spam”*.
- Al pasar los 5 minutos se le quita el mute automáticamente.
- Los admins y el dueño no se ven afectados. Solo los admins pueden activar/desactivar estas funciones por grupo (`.antilink on/off`).

---

## 🎨 Imágenes con IA (`.img`)

Por defecto usa **Pollinations** — **gratis y sin clave** (https://pollinations.ai). No tienes que hacer nada.

Si quieres usar **OpenAI** (de pago):
1. Consigue una clave en https://platform.openai.com/api-keys
2. Pégala en `config.js` → `openAiApiKey: 'sk-...'`
   **o** crea el archivo `.env` con `OPENAI_API_KEY=sk-...` (copia `.env.example`).
3. En `config.js` pon `imageProvider: 'openai'`.

Si el proveedor elegido falla, el bot prueba automáticamente el otro (si hay clave).

---

## 🔧 Soluciones rápidas

- **“El código no llega / caduca”**: pide un código nuevo reiniciando el bot y úsalo enseguida (caduca rápido).
- **“loggedOut”**: borra la carpeta `./session` y vuelve a vincular.
- **El bot no responde en un grupo**: asegúrate de que sea **admin** del grupo (necesita permisos para borrar, silenciar y expulsar).
- **`.sticker` falla**: instala `ffmpeg` e `imagemagick` (Termux: `pkg install ffmpeg imagemagick`).
- **Cambiaron algo en `config.js` y no se aplica**: reinicia el bot.

---

Hecho con ❤️ usando [Baileys](https://github.com/WhiskeySockets/Baileys) v7.
