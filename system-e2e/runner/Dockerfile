# syntax=docker/dockerfile:1.7
# Test runner for the full-system harness: Playwright's browsers and Node,
# the repo's test scripts, and the exact CLI binary shipped in the candidate
# image. Build context: the repository root (see system-e2e/compose.yaml).
# Built with the "default" buildx builder (run.sh sets BUILDX_BUILDER), so
# REDROP_IMAGE may be an image that exists only in the local Docker store.
ARG REDROP_IMAGE=redrop:scan
# The release the upgrade profile starts from; its CLI seeds the old server.
# The other profiles leave it at the candidate, so nothing extra is pulled.
ARG REDROP_PREVIOUS_IMAGE=${REDROP_IMAGE}
FROM ${REDROP_IMAGE} AS candidate
FROM ${REDROP_PREVIOUS_IMAGE} AS previous

# Matches @playwright/test in web/package-lock.json; bump both together.
FROM mcr.microsoft.com/playwright:v1.65.2-noble@sha256:d25b33f3d4d72b7cdc149823ebe8ced8df5d9cd2ceb543cfc92e1bfac071d2e5
ARG TARGETARCH
# libnss-myhostname resolves *.localhost to loopback for curl, Python, Node
# and getent alike, as Chromium already does on its own.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl jq libnss-myhostname libnss3-tools openssl python3 \
 && rm -rf /var/lib/apt/lists/* \
 && sed -i -E 's/^hosts:.*/hosts:          files myhostname dns/' /etc/nsswitch.conf
COPY --from=candidate /usr/share/redrop/cli/redrop-linux-${TARGETARCH} /usr/local/bin/redrop
COPY --from=previous /usr/share/redrop/cli/redrop-linux-${TARGETARCH} /usr/local/bin/redrop-previous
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
RUN npm ci --no-audit --no-fund --ignore-scripts && npm cache clean --force
# .dockerignore keeps node_modules out, so these copies leave the install alone.
COPY web/ ./
COPY scripts/ /src/scripts/
COPY system-e2e/runner/suite.sh /usr/local/bin/redrop-system-e2e
COPY system-e2e/runner/proxy-suite.sh /usr/local/bin/redrop-system-e2e-proxy
COPY system-e2e/runner/upgrade-suite.sh /usr/local/bin/redrop-system-e2e-upgrade
COPY system-e2e/runner/schema-tool.py /usr/local/lib/redrop-system-e2e/schema-tool.py
# The proxy profile's Playwright suite and mock services. Playwright and its
# types come from web/node_modules, which the symlink makes visible here.
COPY system-e2e/playwright.config.ts system-e2e/tsconfig.json /src/system-e2e/
COPY system-e2e/helpers/ /src/system-e2e/helpers/
COPY system-e2e/tests/ /src/system-e2e/tests/
COPY system-e2e/mocks/ /src/system-e2e/mocks/
# A named volume copies this directory's owner when it is first created, so
# the suite (uid 65532) can keep its state across the server restart, and the
# upgrade profile's schema tool can write the rollback copy of the database.
RUN ln -s /src/web/node_modules /src/system-e2e/node_modules \
 && mkdir /state /rollback && chown 65532:65532 /state /rollback
WORKDIR /src
ENTRYPOINT ["/usr/local/bin/redrop-system-e2e"]
