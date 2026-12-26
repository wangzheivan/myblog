# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY admin/package*.json ./
RUN npm ci --no-audit --no-fund
COPY admin/ ./
RUN npm run build

FROM build AS production-deps
RUN npm prune --omit=dev

FROM node:22-bookworm-slim AS runtime
ARG TARGETARCH
ARG HUGO_VERSION=0.163.3
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates curl libstdc++6 \
    && arch="${TARGETARCH:-$(dpkg --print-architecture)}" \
    && case "$arch" in amd64|arm64) ;; *) echo "Unsupported architecture: $arch"; exit 1 ;; esac \
    && curl -fsSL --retry 3 "https://github.com/gohugoio/hugo/releases/download/v${HUGO_VERSION}/hugo_extended_${HUGO_VERSION}_linux-${arch}.tar.gz" -o /tmp/hugo.tar.gz \
    && curl -fsSL --retry 3 "https://github.com/gohugoio/hugo/releases/download/v${HUGO_VERSION}/hugo_${HUGO_VERSION}_checksums.txt" -o /tmp/checksums.txt \
    && cd /tmp && file="hugo_extended_${HUGO_VERSION}_linux-${arch}.tar.gz" \
    && checksum="$(awk -v file="$file" '$2 == file {print $1}' checksums.txt)" \
    && test -n "$checksum" && echo "$checksum  hugo.tar.gz" | sha256sum -c - \
    && tar -xzf hugo.tar.gz -C /usr/local/bin hugo && hugo version \
    && rm -rf /tmp/hugo.tar.gz /tmp/checksums.txt /var/lib/apt/lists/*
ENV NODE_ENV=production CMS_DATA_DIR=/data CMS_HOST=0.0.0.0 CMS_PORT=3000
WORKDIR /app
COPY --from=build --chown=node:node /app/package.json ./
COPY --from=production-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
RUN mkdir /data && chown node:node /data && chmod 700 /data
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s CMD node -e "fetch('http://127.0.0.1:3000/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "dist/server/index.js"]

# Optional reproducible test image; the default final image stays lean.
FROM build AS test
USER root
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates libstdc++6 && rm -rf /var/lib/apt/lists/*
COPY --from=runtime /usr/local/bin/hugo /usr/local/bin/hugo
ENV HUGO_BIN=/usr/local/bin/hugo
USER node
CMD ["npm", "test"]

FROM runtime AS final
