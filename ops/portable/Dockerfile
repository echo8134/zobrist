FROM node:26.12.0-bookworm-slim AS web
WORKDIR /build/crates/app/view
COPY crates/app/view/package.json crates/app/view/pnpm-lock.yaml crates/app/view/pnpm-workspace.yaml ./
RUN npm install --global "$(node -p 'require("./package.json").packageManager')" \
    && pnpm install --frozen-lockfile
COPY crates/app/view/ ./
RUN pnpm run build:web
RUN chmod -R a+rX /build/target/web

FROM rust:1.100.1-bookworm AS server
WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY crates/ crates/
RUN cargo build --locked --release --jobs 2 --package zobrist-server

FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates libssl3 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=server /build/target/release/zobrist-server /usr/local/bin/
COPY --from=web /build/target/web/ /opt/zobrist/web/
USER 1000:1000
ENTRYPOINT ["/usr/local/bin/zobrist-server"]
