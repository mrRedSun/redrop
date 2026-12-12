# syntax=docker/dockerfile:1.7
# Multi-arch image: build stages run on the build platform and cross-compile.
# Base images are pinned by tag and multi-arch index digest; Dependabot
# proposes updates to both together.

# --- Dashboard and separate share build (both embedded into the server) ---
FROM --platform=$BUILDPLATFORM node:25-alpine@sha256:bdf2cca6fe3dabd014ea60163eca3f0f7015fbd5c7ee1b0e9ccb4ced6eb02ef4 AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
COPY internal/webui/dist/.gitkeep /src/internal/webui/dist/.gitkeep
COPY internal/content/ui/dist/.gitkeep /src/internal/content/ui/dist/.gitkeep
RUN npm run build

# --- Go module cache shared by the CLI and server stages ---
FROM --platform=$BUILDPLATFORM golang:1.26.12-alpine@sha256:d8fb4fff81351d1107e8cf6e1e542e556dcb78bb55e70631c65813e4a4e685dd AS gobase
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd ./cmd
COPY internal ./internal
COPY pkg ./pkg

# --- CLI binaries for every supported platform (served by /install.sh) ---
FROM gobase AS cli
ARG VERSION=dev
ARG COMMIT=
ARG DATE=
RUN set -eu; mkdir -p /out/cli; \
    for target in linux/amd64 linux/arm64 darwin/amd64 darwin/arm64 windows/amd64 windows/arm64; do \
      os=${target%/*}; arch=${target#*/}; ext=""; [ "$os" = windows ] && ext=.exe; \
      CGO_ENABLED=0 GOOS=$os GOARCH=$arch go build -trimpath \
        -ldflags "-s -w -X main.version=${VERSION} -X main.commit=${COMMIT} -X main.date=${DATE}" \
        -o "/out/cli/redrop-$os-$arch$ext" ./cmd/redrop; \
    done; \
    cd /out/cli && sha256sum redrop-* > SHA256SUMS

# --- Server for the target platform ---
FROM gobase AS server
ARG VERSION=dev
ARG COMMIT=
ARG DATE=
ARG TARGETOS
ARG TARGETARCH
COPY --from=web /src/internal/webui/dist ./internal/webui/dist
COPY --from=web /src/internal/content/ui/dist ./internal/content/ui/dist
# Run on the build platform before cross-compilation; validates embedded bytes.
RUN go run ./cmd/redrop-server check-assets
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath \
      -ldflags "-s -w -X github.com/mrRedSun/redrop/internal/httpapi.Version=${VERSION} -X github.com/mrRedSun/redrop/internal/httpapi.Commit=${COMMIT} -X github.com/mrRedSun/redrop/internal/httpapi.Date=${DATE}" \
      -o /out/redrop-server ./cmd/redrop-server \
 && mkdir -p /out/data

# --- Runtime: distroless, non-root ---
FROM gcr.io/distroless/static-debian13:nonroot@sha256:8ce6dd87e9823c5b48dcfb2c8604714ccb351ce59607327bcc4957448da279b5
ARG VERSION=dev
LABEL org.opencontainers.image.title="redrop" \
      org.opencontainers.image.description="Self-hosted sharing for agent artifacts" \
      org.opencontainers.image.source="https://github.com/mrRedSun/redrop" \
      org.opencontainers.image.version="${VERSION}"
COPY --from=server /out/redrop-server /usr/local/bin/redrop-server
COPY --from=cli /out/cli /usr/share/redrop/cli
COPY NOTICE /usr/share/doc/redrop/NOTICE
COPY --from=server --chown=65532:65532 /out/data /data
ENV REDROP_LISTEN=:8080 \
    REDROP_DATA_DIR=/data \
    REDROP_CLI_DIR=/usr/share/redrop/cli
EXPOSE 8080
VOLUME ["/data"]
USER 65532:65532
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["/usr/local/bin/redrop-server", "healthcheck"]
ENTRYPOINT ["/usr/local/bin/redrop-server"]
CMD ["serve"]
