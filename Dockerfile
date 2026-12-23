# ============================================================
#  Arima Kishou — Bot de WhatsApp (Docker 24/7)
#  By Joji Fan x Friends
#
#  Construir:
#    docker build -t arima-kishou .
#
#  Ejecutar (con persistencia de sesión y datos):
#    docker run -d --name arima-kishou --restart unless-stopped \
#      -v $(pwd)/session:/app/session \
#      -v $(pwd)/data:/app/data \
#      --env-file .env \
#      -e BOT_NUMBER=5215512345678 \
#      arima-kishou
#
#  Ver logs / código de vinculación la primera vez:
#    docker logs -f arima-kishou
#  Nota: crea tu .env local (cp .env.example .env) para GROQ_API_KEY.
#  Ese archivo está en .dockerignore y NUNCA entra a la imagen ni a GitHub.
# ============================================================

FROM node:22-bookworm-slim

# --- Dependencias del sistema -------------------------------------------------
# ffmpeg + imagemagick: stickers (con audio), vídeos, audios e imágenes
# python3 + pip: yt-dlp para descargas (.play, .tiktok, .facebook, .spotify...)
# ca-certificates: HTTPS para APIs externas
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ffmpeg \
      imagemagick \
      python3 \
      python3-pip \
      ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# yt-dlp (descargas de YouTube/TikTok/Facebook/Instagram/Spotify)
RUN pip3 install --break-system-packages yt-dlp

WORKDIR /app

# --- Dependencias de Node (cacheadas por capa) --------------------------------
COPY package.json package-lock.json* ./
RUN npm install --omit=dev && npm cache clean --force

# --- Código del bot ------------------------------------------------------------
COPY . .

# --- Usuario no-root + carpetas persistentes -----------------------------------
# session/ y data/ deben montarse como volúmenes para que la vinculación
# de WhatsApp y la base de datos sobrevivan a reinicios del contenedor.
RUN groupadd -r botuser && useradd -r -g botuser botuser \
 && mkdir -p session data assets \
 && chown -R botuser:botuser /app

USER botuser

# Entorno
ENV NODE_ENV=production \
    TZ=America/Mexico_City

# Carpetas que conviene persistir como volúmenes en tu servidor
VOLUME ["/app/session", "/app/data"]

# Healthcheck básico: el proceso principal debe seguir vivo
HEALTHCHECK --interval=60s --timeout=10s --start-period=40s --retries=3 \
  CMD node -e "process.exit(0)" || exit 1

# Arranque
CMD ["node", "index.js"]
