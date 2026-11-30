FROM alpine:3.24.2 AS openssl-packages

# Keep Alpine's package layout and install the fixed OpenSSL maintenance snapshot as
# actual packages, with its prerelease version visible in the runtime package inventory.
ARG TARGETARCH
RUN test "$TARGETARCH" = amd64
RUN apk add --no-cache alpine-sdk perl linux-headers python3
WORKDIR /package/openssl
ADD --checksum=sha256:3db5f8f76df5014cc263e59f21c3399766b35c2e4d3cdbf1cbaab5c6138a0c2d \
    https://raw.githubusercontent.com/alpinelinux/aports/e45fa001e34b089f289562905536e6a371323c10/main/openssl/APKBUILD APKBUILD.upstream
ADD --checksum=sha256:0b3a36c0f1b3d8e0adcf02c251374ce4d2578b0c9f4b88207bf85c5c1b58c7d8 \
    https://raw.githubusercontent.com/alpinelinux/aports/e45fa001e34b089f289562905536e6a371323c10/main/openssl/auxv.patch auxv.patch
ADD --checksum=sha256:441311401af66e9f1b4b38730827ade609669196f91c56b82351a7226b903755 \
    https://raw.githubusercontent.com/alpinelinux/aports/e45fa001e34b089f289562905536e6a371323c10/main/openssl/openssl-fips.post-install openssl-fips.post-install
ADD --checksum=sha256:8d8d4a5509a0b7eb1889cc429c8c18d2089b690026183d4305aaf9b9ad249cb5 \
    https://codeload.github.com/openssl/openssl/tar.gz/563be06b621a23409ec96a53c92ac3b65096817c openssl-563be06b621a23409ec96a53c92ac3b65096817c.tar.gz
COPY scripts/prepare-openssl-apk.py /tmp/prepare-openssl-apk.py
RUN python3 /tmp/prepare-openssl-apk.py \
    && abuild-keygen -a -n -q \
    && cp /root/.abuild/*.rsa.pub /etc/apk/keys/ \
    && JOBS="$(nproc)" abuild -F -r -P /packages \
    && mkdir -p /runtime-packages/keys \
    && cp /etc/apk/keys/* /runtime-packages/keys/ \
    && cp /packages/package/x86_64/libcrypto3-3.5.10_pre20261130-r0.apk \
          /packages/package/x86_64/libssl3-3.5.10_pre20261130-r0.apk /runtime-packages/

FROM alpine:3.24.2 AS node-base
RUN apk upgrade --no-cache
RUN --mount=type=bind,from=openssl-packages,source=/runtime-packages,target=/runtime-packages \
    apk add --no-cache --keys-dir /runtime-packages/keys \
        /runtime-packages/libcrypto3-3.5.10_pre20261130-r0.apk \
        /runtime-packages/libssl3-3.5.10_pre20261130-r0.apk \
        nodejs-current=26.13.1-r0 ca-certificates \
    && addgroup -g 1000 node \
    && adduser -u 1000 -G node -s /bin/sh -D node \
    && node -e 'const assert = require("node:assert/strict"); assert.equal(process.config.variables.node_shared_openssl, true); assert.equal(process.versions.node, "26.13.1"); assert.equal(process.versions.openssl, "3.5.10-dev"); assert.equal(process.versions.undici, "8.12.4")'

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
