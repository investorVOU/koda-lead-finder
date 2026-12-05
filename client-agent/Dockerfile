FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends tini && rm -rf /var/lib/apt/lists/*
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

# Official release 2026.12.4-e734a72f5, immutable digest. AGPL source/license are retained.
FROM searxng/searxng@sha256:a20a461d9fc6b6ac3715291d8aa2b180ba0ce479a0663cbe068a5ee95e77f7b9
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4310 BUNDLED_SEARXNG=true INTEGRATED_WORKER=true HOME=/tmp USER=searxng
WORKDIR /app
# Both images use glibc. Node dependencies are pure JS; no Debian native addons are copied.
COPY --from=build /usr/local/bin/node /usr/local/bin/node
COPY --from=build /usr/bin/tini /usr/local/bin/tini
COPY --from=build --chown=977:977 /app/package*.json ./
COPY --from=build --chown=977:977 /app/node_modules ./node_modules
COPY --from=build --chown=977:977 /app/dist ./dist
COPY --from=build --chown=977:977 /app/migrations ./migrations
COPY --from=build --chown=977:977 /app/config ./config
COPY --from=build --chown=977:977 /app/supabase ./supabase
COPY --from=build --chown=977:977 /app/docker ./docker
COPY --chown=977:977 docker/kodarai_*.py /usr/local/searxng/searx/engines/
USER 977:977
EXPOSE 4310
HEALTHCHECK --interval=30s --timeout=5s CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
ENTRYPOINT ["/usr/local/bin/tini", "--", "node", "docker/start.mjs"]
