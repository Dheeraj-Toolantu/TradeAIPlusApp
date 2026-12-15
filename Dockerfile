# TradeAI+ PDL-BF trading server (Cloud Run). The mobile app itself is served by Firebase Hosting.
FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/package.json
COPY client/package.json client/package.json
RUN npm ci --workspace=@tradeai/server --omit=dev --no-audit --no-fund && npm cache clean --force
COPY server/src server/src
COPY server/tsconfig.json server/tsconfig.json
WORKDIR /app/server
USER node
# Cloud Run sets PORT (8080).
CMD ["/app/node_modules/.bin/tsx", "src/server.ts"]
