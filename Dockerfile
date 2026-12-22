FROM node:22-bookworm-slim

# ffmpeg e imagemagick son necesarios para .sticker
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg imagemagick ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install --omit=dev

COPY . .

# La carpeta session/ y data/ deben persistir: móntalas como volumen
# en tu servidor (ver README.md, sección Nube 24/7).
RUN mkdir -p session data assets

ENV NODE_ENV=production

CMD ["node", "index.js"]
