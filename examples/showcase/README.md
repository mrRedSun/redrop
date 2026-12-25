# redrop Showcase Kit

This directory contains lightweight, self-contained sample artifacts for every live redrop type featured on the opt-in `/examples` gallery (`REDROP_MARKETING_PAGE=true`).

## Included samples

| Catalog ID | Path | Artifact type |
| --- | --- | --- |
| `html-report` | `html-report/index.html` | Self-contained HTML performance audit (`plain/html`) |
| `markdown-doc` | `markdown-doc/architecture-notes.md` | Rendered Markdown doc page (`plain/html`) |
| `bundle-site` | `bundle-site/` | Multi-file interactive SPA calculator (`plain/bundle`, `--spa`) |
| `bundle-code` | `bundle-code/` | Small multi-language repo (`plain/bundle`, `--browse-files`) |
| `file-image` | `file-image/topology.svg` | Origin-isolation SVG diagram (`plain/file`) |
| `file-media` | `file-media/chime.wav` | 1-second synthesized WAV audio clip (`plain/file`) |
| `file-code` | `file-code/release-manifest.json` | Release manifest JSON preview (`plain/file`) |
| `review-guide` | `review-guide/guide.json` + `change.diff` | Guided diff tour (`review/review`) |
| `e2e-encrypted` | `e2e-encrypted/incident-postmortem.html` | Client-side AES-256-GCM encrypted report (`--e2e`) |
| `password-gate` | `password-gate/launch-brief.html` | Password-protected brief (`--password redrop-demo`) |

`tunnel-live` is intentionally omitted from `publish.sh` because CLI tunnels stay online only while `redrop tunnel` runs locally.

## Publishing and wiring `/examples`

1. Authenticate the CLI against your server (ensure `REDROP_ALLOW_NEVER=true` is enabled for the account):

   ```sh
   redrop login
   ```

2. Run `publish.sh` to publish all 10 never-expiring examples and generate `examples.json`:

   ```sh
   ./examples/showcase/publish.sh /etc/redrop/examples.json
   ```

   Pass `SHOWCASE_PASSPHRASE` to override the default public demo passphrase (`redrop-demo`), or `REDROP_BIN` to point at a custom `redrop` binary.

3. Configure your server environment:

   ```sh
   REDROP_MARKETING_PAGE=true
   REDROP_MARKETING_EXAMPLES_FILE=/etc/redrop/examples.json
   ```

The server validates every key and URL in `REDROP_MARKETING_EXAMPLES_FILE` at startup, ensuring each link belongs to your configured `REDROP_CONTENT_URL` (or `REDROP_PUBLIC_URL/e/<slug>#k=...` for `e2e-encrypted`).
