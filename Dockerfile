FROM node:24-slim

ENV NODE_ENV=production \
    TZ=Europe/Paris \
    DATA_DIR=/app/data \
    LOG_DIR=/app/logs

# Polices système + fontconfig pour le rendu SVG -> PNG propre avec sharp sous Linux
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      fontconfig \
      fonts-dejavu-core \
      fonts-liberation \
      tzdata \
    && fc-cache -f \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Installer les dépendances production uniquement
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Copier le code applicatif (la config est injectée via variables d'environnement Dokploy)
COPY src ./src
COPY config.example.json ./config.example.json

# Préparer les répertoires persistants (volumes Dokploy)
RUN mkdir -p /app/data /app/logs /app/assets/generated

VOLUME ["/app/data", "/app/logs"]

CMD ["node", "src/index.js"]
