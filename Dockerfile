# One image for every service. docker-compose picks the entrypoint.
FROM node:24-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
COPY web/package.json web/
RUN npm ci --ignore-scripts
COPY web web
RUN npm run build

FROM node:24-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY web/package.json web/
# --ignore-scripts also skips onnxruntime's optional GPU download. The CPU build ships in the package.
RUN npm ci --omit=dev --ignore-scripts --workspaces=false
COPY src/gateway/embed.ts src/gateway/embed.ts
# The embedding model is baked in, so a restart never depends on a download.
RUN MODEL_DIR=/app/models node -e "import('./src/gateway/embed.ts').then(async (m) => { await m.embed('warm up'); process.exit(0) })"

FROM node:24-slim
ENV NODE_ENV=production MODEL_DIR=/app/models
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY --from=deps /app/models models
COPY --from=web /app/web/dist web/dist
COPY package.json ./
COPY migrations migrations
COPY src src
USER node
CMD ["node", "src/gateway/main.ts"]
