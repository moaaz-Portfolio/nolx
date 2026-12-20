# NOLX على سيرفر. Node + Chromium.
FROM node:22-bookworm-slim

ENV TZ=Africa/Cairo \
    NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    DB_PATH=/data/nolx.db \
    BROWSER_SESSIONS_DIR=/data/profiles \
    BROWSER_HEADLESS=1 \
    BROWSER_CHANNEL= \
    BROWSER_ARGS=--no-sandbox,--disable-dev-shm-usage,--disable-gpu

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev --no-audit --no-fund

RUN npm install --no-save patchright@latest >/dev/null 2>&1 || true
RUN npx --yes patchright install --with-deps chromium || npx --yes playwright install --with-deps chromium

COPY . .
RUN mkdir -p /data && chown -R node:node /data /app
USER node

CMD ["node", "bot.js"]
