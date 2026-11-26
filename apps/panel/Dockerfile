# =============================================================
#  AI PANEL — Dockerfile
#  Derleme bağlamı: depo kökü (docker-compose.yml bunu ayarlar)
#
#  Next.js "standalone" çıktısı: yalnızca gerekli dosyalar kopyalanır.
# =============================================================

FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY apps/gateway/package.json apps/gateway/
COPY apps/panel/package.json apps/panel/
RUN npm ci --no-audit --no-fund --workspace @aip/panel --include-workspace-root

FROM deps AS build
ENV NEXT_TELEMETRY_DISABLED=1
COPY packages/core packages/core
COPY apps/panel apps/panel
RUN npm run build -w @aip/panel


FROM node:22-bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends tini curl \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000 \
    NODE_OPTIONS="--max-old-space-size=384"

WORKDIR /app
COPY --from=build --chown=node:node /app/apps/panel/.next/standalone ./
COPY --from=build --chown=node:node /app/apps/panel/.next/static ./apps/panel/.next/static
COPY --from=build --chown=node:node /app/apps/panel/public ./apps/panel/public
USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3000/api/health || exit 1

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "apps/panel/server.js"]
