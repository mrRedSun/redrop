# syntax=docker/dockerfile:1.7
# Test runner for the full-system harness: Playwright's browsers and Node,
# the repo's test scripts, and the exact CLI binary shipped in the candidate
# image. Build context: the repository root (see system-e2e/compose.yaml).
# Built with the "default" buildx builder (run.sh sets BUILDX_BUILDER), so
# REDROP_IMAGE may be an image that exists only in the local Docker store.
ARG REDROP_IMAGE=redrop:scan
FROM ${REDROP_IMAGE} AS candidate

# Matches @playwright/test in web/package-lock.json; bump both together.
FROM mcr.microsoft.com/playwright:v1.65.2-noble@sha256:d25b33f3d4d72b7cdc149823ebe8ced8df5d9cd2ceb543cfc92e1bfac071d2e5
ARG TARGETARCH
# libnss-myhostname resolves *.localhost to loopback for curl, Python, Node
# and getent alike, as Chromium already does on its own.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl jq libnss-myhostname openssl python3 \
 && rm -rf /var/lib/apt/lists/* \
 && sed -i -E 's/^hosts:.*/hosts:          files myhostname dns/' /etc/nsswitch.conf
COPY --from=candidate /usr/share/redrop/cli/redrop-linux-${TARGETARCH} /usr/local/bin/redrop
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund --ignore-scripts && npm cache clean --force
# .dockerignore keeps node_modules out, so these copies leave the install alone.
COPY web/ ./
COPY scripts/ /src/scripts/
COPY system-e2e/runner/suite.sh /usr/local/bin/redrop-system-e2e
WORKDIR /src
ENTRYPOINT ["/usr/local/bin/redrop-system-e2e"]
