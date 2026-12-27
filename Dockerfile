# CROK application image. Node 22, Nitro node-server build.
# Build: docker compose build
# The database is a separate service. Migrations run when the container starts.

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ENV NITRO_PRESET=node-server
RUN node scripts/check-node.mjs && node scripts/write-build-info.mjs && node scripts/with-app-env.mjs vite build

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000
ENV CROK_DATA_DIR=/var/lib/crok
RUN useradd --system --home /var/lib/crok --shell /usr/sbin/nologin crok \
  && mkdir -p /var/lib/crok/files /var/lib/crok/backups \
  && chown -R crok:crok /var/lib/crok
COPY --from=build --chown=crok:crok /app/.output ./.output
COPY --from=build --chown=crok:crok /app/migrations ./migrations
COPY --from=build --chown=crok:crok /app/scripts ./scripts
COPY --from=build --chown=crok:crok /app/package.json ./package.json
COPY --from=build --chown=crok:crok /app/node_modules ./node_modules
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod 755 /usr/local/bin/docker-entrypoint.sh
USER crok
EXPOSE 3000
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
