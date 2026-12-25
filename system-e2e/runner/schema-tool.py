"""Database copy for the upgrade profile's rollback-refusal check.

Runs in the runner image (system-e2e/run.sh starts it, no network) with the
upgraded server's data volume read-only at /live and a scratch volume at
/rollback:

  schema-tool.py bump   copy /live/redrop.db to /rollback, raise its
                        PRAGMA user_version by one, and print what it did
  schema-tool.py sum    print the copy's SHA-256 and user_version

Both print one JSON object. The copy stays in WAL mode with its write-ahead
log checkpointed away, so a server that opens it (with journal_mode=WAL) and
refuses to migrate has no reason to write to the file.
"""

import hashlib
import json
import os
import shutil
import sqlite3
import sys

LIVE = "/live/redrop.db"
COPY = "/rollback/redrop.db"


def header_version(path):
    """PRAGMA user_version as stored in the file header (bytes 60-63, big-endian)."""
    with open(path, "rb") as f:
        f.seek(60)
        return int.from_bytes(f.read(4), "big")


def summary(path):
    with open(path, "rb") as f:
        digest = hashlib.sha256(f.read()).hexdigest()
    return {
        "sha256": digest,
        "user_version": header_version(path),
        "sidecars": sorted(n for n in os.listdir(os.path.dirname(path)) if n.startswith("redrop.db-")),
    }


def bump():
    for suffix in ("-wal", "-shm"):
        if os.path.exists(COPY + suffix):
            os.remove(COPY + suffix)
    shutil.copyfile(LIVE, COPY)
    if os.path.exists(LIVE + "-wal"):
        shutil.copyfile(LIVE + "-wal", COPY + "-wal")
    db = sqlite3.connect(COPY, isolation_level=None)
    try:
        mode = db.execute("PRAGMA journal_mode").fetchone()[0]
        if mode != "wal":
            raise SystemExit(f"the server's database is in {mode} mode, not wal")
        before = db.execute("PRAGMA user_version").fetchone()[0]
        db.execute(f"PRAGMA user_version = {int(before) + 1}")
        db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        after = db.execute("PRAGMA user_version").fetchone()[0]
    finally:
        db.close()
    out = summary(COPY)
    if out["user_version"] != after or after != before + 1:
        raise SystemExit(f"user_version {before} -> {after}, header says {out['user_version']}")
    if out["sidecars"]:
        raise SystemExit(f"the copy still has {out['sidecars']} after the checkpoint")
    out["from_user_version"] = before
    return out


def main():
    cmd = sys.argv[1] if len(sys.argv) == 2 else ""
    if cmd == "bump":
        out = bump()
    elif cmd == "sum":
        out = summary(COPY)
    else:
        raise SystemExit("usage: schema-tool.py bump|sum")
    print(json.dumps(out, sort_keys=True))


if __name__ == "__main__":
    main()
