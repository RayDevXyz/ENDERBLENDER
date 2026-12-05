# syntax=docker/dockerfile:1
# EnderBlender: web client + Rust server + PrusaSlicer CLI in one image.

FROM node:22-bookworm-slim AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM rust:1-bookworm AS server
WORKDIR /src/server
COPY server/ ./
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/server/target \
    cargo build --release --locked && cp target/release/enderblender-server /usr/local/bin/

# Ubuntu 24.04 ships PrusaSlicer 2.7 (CLI works headless; no display needed).
FROM ubuntu:24.04
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends prusa-slicer ca-certificates tini \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --create-home --home-dir /var/lib/enderblender enderblender
COPY --from=server /usr/local/bin/enderblender-server /usr/local/bin/
COPY --from=web /src/web/dist /usr/share/enderblender/web
ENV EB_BIND=0.0.0.0:8080 \
    EB_DATA_DIR=/data \
    EB_WEB_DIR=/usr/share/enderblender/web \
    EB_SLICER_BIN=/usr/bin/prusa-slicer \
    HOME=/var/lib/enderblender
RUN mkdir /data && chown enderblender /data
USER enderblender
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD ["/bin/bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/8080"]
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["enderblender-server"]
