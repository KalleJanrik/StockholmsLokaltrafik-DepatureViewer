FROM node:24-alpine

# Release version, passed in by CI (see .github/workflows/docker-publish.yml).
ARG APP_VERSION=dev
LABEL org.opencontainers.image.version=$APP_VERSION

ENV NODE_ENV=production \
    APP_VERSION=$APP_VERSION \
    PORT=3000

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server.js views-store.js screen.js boats.js boat-map.js ./
COPY scripts ./scripts
COPY public ./public

# Run as the image's built-in non-root "node" user. The data folder holds the
# GTFS caches; keep it on a volume so restarts don't re-download the SL zip.
RUN mkdir -p data && chown -R node:node data
USER node
VOLUME ["/app/data"]

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/api/health" > /dev/null || exit 1

CMD ["node", "server.js"]
