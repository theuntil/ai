# =============================================================
#  AI GEÇİDİ — Dockerfile
#  Derleme bağlamı: depo kökü (docker-compose.yml bunu ayarlar)
#
#  Çıktı tek bir JavaScript dosyası (tüm bağımlılıklar içinde).
#  Çalışma imajında node_modules YOK: küçük, hızlı, saldırı yüzeyi dar.
# =============================================================

FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY apps/gateway/package.json apps/gateway/
COPY apps/panel/package.json apps/panel/
RUN npm ci --no-audit --no-fund --workspace @aip/gateway --include-workspace-root

FROM deps AS build
COPY packages/core packages/core
COPY apps/gateway apps/gateway
RUN npm run build -w @aip/gateway


FROM node:22-bookworm-slim AS runtime

# tini: sinyalleri düzgün iletir (temiz kapanış)
# curl: sağlık kontrolü · ca-certificates: sağlayıcılara HTTPS
RUN apt-get update && apt-get install -y --no-install-recommends tini ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    PORT=8080 \
    NODE_OPTIONS="--max-old-space-size=384 --enable-source-maps"

WORKDIR /app
COPY --from=build --chown=node:node /app/apps/gateway/dist ./dist
USER node
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8080/health || exit 1

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/index.js"]
