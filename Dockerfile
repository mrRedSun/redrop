# syntax=docker/dockerfile:1.7
# Multi-arch image: build stages run on the build platform and cross-compile.
# Base images are pinned by tag and multi-arch index digest; Dependabot
# proposes updates to both together.

# --- Dashboard and separate share build (both embedded into the server) ---
FROM --platform=$BUILDPLATFORM node:25-alpine@sha256:bdf2cca6fe3dabd014ea60163eca3f0f7015fbd5c7ee1b0e9ccb4ced6eb02ef4 AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
COPY web/packages/design/package.json ./packages/design/package.json
COPY web/packages/security-core/package.json ./packages/security-core/package.json
COPY web/packages/render-workers/package.json ./packages/render-workers/package.json
COPY web/packages/ui/package.json ./packages/ui/package.json
COPY web/packages/artifact-views/package.json ./packages/artifact-views/package.json
COPY web/packages/review/package.json ./packages/review/package.json
COPY web/apps/share/package.json ./apps/share/package.json
COPY web/apps/dashboard/package.json ./apps/dashboard/package.json
COPY web/apps/marketing/package.json ./apps/marketing/package.json
COPY web/apps/emails/package.json ./apps/emails/package.json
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
COPY scripts/build-cli.sh ./scripts/build-cli.sh
RUN VERSION="${VERSION}" COMMIT="${COMMIT}" DATE="${DATE}" scripts/build-cli.sh /out/cli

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
