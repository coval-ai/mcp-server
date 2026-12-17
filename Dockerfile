FROM alpine:3.24.2 AS node-base

# Alpine's Node package links against the OpenSSL packages tracked in the image.
ARG TARGETARCH
RUN test "$TARGETARCH" = amd64 \
    && apk upgrade --no-cache \
    && apk add --no-cache \
        'busybox>=1.37.0-r34' 'sqlite-libs>=3.54.1-r1' \
        libcrypto3=3.5.10-r0 libssl3=3.5.10-r0 \
        nodejs-current=26.13.1-r0 ca-certificates \
    && addgroup -g 1000 node \
    && adduser -u 1000 -G node -s /bin/sh -D node \
    && node -e 'const assert = require("node:assert/strict"); assert.equal(process.config.variables.node_shared_openssl, true); assert.equal(process.versions.node, "26.13.1"); assert.equal(process.versions.openssl, "3.5.10"); assert.equal(process.versions.undici, "8.12.4")'

FROM node-base AS npm-base
RUN apk add --no-cache npm=11.12.1-r0
WORKDIR /app
COPY package.json package-lock.json ./

FROM npm-base AS build
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM npm-base AS production-dependencies
RUN npm ci --omit=dev

FROM node-base AS runtime

ARG COVAL_MCP_SOURCE_SHA=unknown
ARG COVAL_MCP_ENV=local
ENV NODE_ENV=production \
    COVAL_MCP_SOURCE_SHA=${COVAL_MCP_SOURCE_SHA} \
    DD_ENV=${COVAL_MCP_ENV} \
    DD_SERVICE=coval-mcp-server \
    DD_VERSION=${COVAL_MCP_SOURCE_SHA}
LABEL org.opencontainers.image.revision=${COVAL_MCP_SOURCE_SHA}
WORKDIR /app
COPY package.json package-lock.json ./
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --chmod=755 scripts/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

USER node
ENTRYPOINT ["docker-entrypoint.sh"]
EXPOSE 8080
CMD ["node", "dist/remote.js"]
