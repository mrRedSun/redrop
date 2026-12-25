# Content-Addressed Blob Storage Notes

These notes document how a single-binary artifact server stores immutable file blobs alongside a SQLite metadata index without external object storage.

> **Design rule:** Every write lands in a temporary file inside the same filesystem as the final blob directory, calls `fsync` on both the file and its parent directory, and renames atomically into place.

## Goals

1. Deduplicate identical file contents across versions and bundles using SHA-256 digests.
2. Keep partial uploads invisible to readers until publication commits in SQLite.
3. Bound disk usage per account before blobs are promoted from staging.

## Layout on disk

| Path | Purpose | Mutability |
| --- | --- | --- |
| `/data/redrop.db` | SQLite WAL database for accounts, artifacts, versions, and manifests | Read / write |
| `/data/blobs/<aa>/<bb>/<sha256>` | Content-addressed immutable file blobs sharded by prefix | Write once |
| `/data/staging/<upload-id>` | Chunked upload workspace removed after commit or timeout | Ephemeral |

## Atomic commit flow

```go
func commitBlob(dir, digest string, tmpPath string) error {
	dst := filepath.Join(dir, digest[:2], digest[2:4], digest)
	if err := os.MkdirAll(filepath.Dir(dst), 0o750); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, dst); err != nil {
		return err
	}
	return syncDir(filepath.Dir(dst))
}
```

## Garbage collection

Expired artifacts are purged in two phases:

- **Mark phase:** A periodic sweep deletes expired artifact rows and drops version manifests in one transaction, returning unreferenced blob digests.
- **Sweep phase:** Any digest with zero remaining manifest references and an `mtime` older than the active upload window is unlinked from `/data/blobs/`.

## Operational checks

- Run `/readyz` from your reverse proxy or orchestrator to verify both SQLite query latency and write access to `/data`.
- Back up `/data/redrop.db` using `sqlite3 ... ".backup"` before copying `/data/blobs/` so restored snapshots never reference missing digests.
