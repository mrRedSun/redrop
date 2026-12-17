package blob

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func gcBlob(t *testing.T, s *Store, digit string, body string, at time.Time) string {
	t.Helper()
	hash := strings.Repeat(digit, 64)
	gcBlobAt(t, s, hash, body, at)
	return hash
}

func TestGCContinuesAfterRemoveFailures(t *testing.T) {
	s, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	old := time.Unix(1, 0)
	first := gcBlob(t, s, "0", "blocked first", old)
	second := gcBlob(t, s, "1", "two", old)
	third := gcBlob(t, s, "2", "blocked third", old)
	fourth := gcBlob(t, s, "3", "four", old)
	firstErr, thirdErr := errors.New("first remove failure"), errors.New("third remove failure")
	attempts := make(map[string]bool)
	removed, freed, err := s.gc(nil, time.Now(), func(path string) error {
		attempts[filepath.Base(path)] = true
		switch filepath.Base(path) {
		case first:
			return &fs.PathError{Op: "remove", Path: path, Err: firstErr}
		case third:
			return &fs.PathError{Op: "remove", Path: path, Err: thirdErr}
		default:
			return os.Remove(path)
		}
	})
	if !errors.Is(err, firstErr) || !errors.Is(err, thirdErr) {
		t.Errorf("GC error = %v, want both remove errors", err)
	}
	if removed != 2 || freed != 7 || len(attempts) != 4 {
		t.Errorf("GC stopped after failure: removed=%d freed=%d attempted=%d, want 2, 7, 4", removed, freed, len(attempts))
	}
	for _, hash := range []string{first, third} {
		if _, err := os.Stat(s.path(hash)); err != nil {
			t.Errorf("failed-remove blob %s was lost: %v", hash, err)
		}
	}
	for _, hash := range []string{second, fourth} {
		if _, err := os.Stat(s.path(hash)); !errors.Is(err, fs.ErrNotExist) {
			t.Errorf("later blob %s not collected: %v", hash, err)
		}
	}
}

func TestGCRetainsReferencesAndRecentBlobs(t *testing.T) {
	s, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	old := time.Unix(1, 0)
	referenced := gcBlob(t, s, "0", "referenced", old)
	recent := gcBlob(t, s, "1", "recent", time.Unix(4_102_444_800, 0))
	orphan := gcBlob(t, s, "2", "orphan", old)
	removed, freed, err := s.GC(map[string]struct{}{referenced: {}}, time.Hour)
	if err != nil || removed != 1 || freed != 6 {
		t.Fatalf("GC = %d, %d, %v; want 1, 6, nil", removed, freed, err)
	}
	for _, hash := range []string{referenced, recent} {
		if _, err := os.Stat(s.path(hash)); err != nil {
			t.Fatalf("protected blob %s lost: %v", hash, err)
		}
	}
	if _, err := os.Stat(s.path(orphan)); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("orphan not removed: %v", err)
	}
}

func TestGCIgnoresAlreadyRemovedBlob(t *testing.T) {
	s, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	gcBlob(t, s, "0", "gone", time.Unix(1, 0))
	removed, freed, err := s.gc(nil, time.Now(), func(path string) error {
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
		return &fs.PathError{Op: "remove", Path: path, Err: fs.ErrNotExist}
	})
	if err != nil || removed != 0 || freed != 0 {
		t.Fatalf("missing blob = %d, %d, %v; want 0, 0, nil", removed, freed, err)
	}
}

// TestPutHealsTornBlob: a blob left at its hash path with the wrong size (a
// crash before its writes were synced) is replaced by the next Put of the
// same content, and that Put reads back the exact bytes.
func TestPutHealsTornBlob(t *testing.T) {
	const body = "the whole content of a blob"
	for name, torn := range map[string]string{"empty": "", "truncated": body[:7]} {
		t.Run(name, func(t *testing.T) {
			s, err := New(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			sum := sha256.Sum256([]byte(body))
			hash := hex.EncodeToString(sum[:])
			old := time.Now().Add(-48 * time.Hour)
			gcBlobAt(t, s, hash, torn, old)
			created := map[string]struct{}{}
			got, n, err := s.PutTracked(strings.NewReader(body), -1, created)
			if err != nil {
				t.Fatal(err)
			}
			if got != hash || n != int64(len(body)) {
				t.Fatalf("Put = %s, %d; want %s, %d", got, n, hash, len(body))
			}
			if _, ok := created[hash]; ok {
				t.Error("a healed blob was recorded as newly created, so a rollback could remove it")
			}
			f, err := s.Open(hash)
			if err != nil {
				t.Fatal(err)
			}
			defer f.Close()
			b, err := io.ReadAll(f)
			if err != nil {
				t.Fatal(err)
			}
			if string(b) != body {
				t.Fatalf("read back %q, want %q", b, body)
			}
			if info, _ := f.Stat(); info.Size() != int64(len(body)) {
				t.Fatalf("size %d, want %d", info.Size(), len(body))
			}
			if entries, _ := os.ReadDir(s.TempDir()); len(entries) != 0 {
				t.Errorf("temp files left behind: %v", entries)
			}
		})
	}
}

// TestPutDedupKeepsMatchingBlob: a blob of the right size is kept (not
// rewritten) and its mtime refreshed against GC.
func TestPutDedupKeepsMatchingBlob(t *testing.T) {
	s, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	hash, _, err := s.Put(strings.NewReader("same"), -1)
	if err != nil {
		t.Fatal(err)
	}
	p := s.path(hash)
	old := time.Now().Add(-48 * time.Hour)
	if err := os.Chtimes(p, old, old); err != nil {
		t.Fatal(err)
	}
	before, _ := os.Stat(p)
	created := map[string]struct{}{}
	if _, _, err := s.PutTracked(strings.NewReader("same"), -1, created); err != nil {
		t.Fatal(err)
	}
	after, _ := os.Stat(p)
	if !os.SameFile(before, after) {
		t.Error("a matching blob was replaced")
	}
	if !after.ModTime().After(old) {
		t.Error("dedup hit did not refresh the mtime")
	}
	if len(created) != 0 {
		t.Error("dedup hit recorded as created")
	}
}

func gcBlobAt(t *testing.T, s *Store, hash, body string, at time.Time) {
	t.Helper()
	path := s.path(hash)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, at, at); err != nil {
		t.Fatal(err)
	}
}

// A blob reused (deduplicated) after GC read its modification time survives:
// removeIfOld re-reads the time under the lock put refreshes it under.
func TestGCKeepsBlobReusedDuringSweep(t *testing.T) {
	s, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	body := "reused body"
	sum := sha256.Sum256([]byte(body))
	hash := hex.EncodeToString(sum[:])
	cutoff := time.Now().Add(-time.Minute)
	// The walk saw an old time, then a put reused the blob before
	// removeIfOld took the lock: the blob stays.
	gcBlobAt(t, s, hash, body, time.Unix(1, 0))
	if got, _, err := s.Put(strings.NewReader(body), -1); err != nil || got != hash {
		t.Fatalf("Put = %s, %v", got, err)
	}
	size, gone, err := s.removeIfOld(s.path(hash), cutoff, os.Remove)
	if err != nil || gone || size != int64(len(body)) {
		t.Fatalf("removeIfOld after reuse = %d, %v, %v; want kept", size, gone, err)
	}
	if _, err := os.Stat(s.path(hash)); err != nil {
		t.Fatalf("reused blob lost: %v", err)
	}
	// Without the reuse it goes.
	gcBlobAt(t, s, hash, body, time.Unix(1, 0))
	if _, gone, err := s.removeIfOld(s.path(hash), cutoff, os.Remove); err != nil || !gone {
		t.Fatalf("removeIfOld of an old blob = %v, %v; want removed", gone, err)
	}
}

// GCBefore keeps everything written or reused at or after the cutoff and
// removes older unreferenced blobs.
func TestGCBeforeRespectsCutoff(t *testing.T) {
	s, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	cutoff := time.Now().Add(-time.Hour)
	older := gcBlob(t, s, "a", "older", cutoff.Add(-time.Second))
	newer := gcBlob(t, s, "b", "newer", cutoff.Add(time.Second))
	ref := gcBlob(t, s, "c", "referenced", cutoff.Add(-time.Hour))
	removed, freed, err := s.GCBefore(map[string]struct{}{ref: {}}, cutoff)
	if err != nil || removed != 1 || freed != 5 {
		t.Fatalf("GCBefore = %d, %d, %v; want 1, 5, nil", removed, freed, err)
	}
	if _, err := os.Stat(s.path(older)); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("blob before the cutoff kept: %v", err)
	}
	for _, h := range []string{newer, ref} {
		if _, err := os.Stat(s.path(h)); err != nil {
			t.Errorf("blob %s lost: %v", h, err)
		}
	}
}

// Usage answers from a running total kept by puts, removals and GC, and
// measures with a walk only when it has no recent total.
func TestUsageTracksChangesWithoutWalking(t *testing.T) {
	s, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	gcBlob(t, s, "a", "12345", time.Unix(1, 0))
	if n, err := s.Usage(); err != nil || n != 5 {
		t.Fatalf("first Usage = %d, %v; want 5 (measured)", n, err)
	}
	// A file placed behind the store's back is not seen until the next
	// measurement: proof the next answers come from the running total.
	gcBlob(t, s, "b", "untracked", time.Now())
	h, _, err := s.Put(strings.NewReader("abc"), -1)
	if err != nil {
		t.Fatal(err)
	}
	if n, _ := s.Usage(); n != 8 {
		t.Fatalf("Usage after put = %d, want 8 from the running total", n)
	}
	if _, _, err := s.Put(strings.NewReader("abc"), -1); err != nil { // reuse adds nothing
		t.Fatal(err)
	}
	if err := s.Remove(h); err != nil {
		t.Fatal(err)
	}
	if n, _ := s.Usage(); n != 5 {
		t.Fatalf("Usage after remove = %d, want 5", n)
	}
	// A sweep measures what it keeps: "a" is removed, "untracked" counted.
	if _, _, err := s.GC(nil, time.Hour); err != nil {
		t.Fatal(err)
	}
	if n, _ := s.Usage(); n != 9 {
		t.Fatalf("Usage after GC = %d, want 9 (the sweep's measurement)", n)
	}
	s.mu.Lock()
	s.usedAt = time.Now().Add(-usageMaxAge)
	s.mu.Unlock()
	gcBlob(t, s, "c", "xy", time.Now())
	if n, _ := s.Usage(); n != 11 {
		t.Fatalf("stale Usage = %d, want 11 (measured again)", n)
	}
}
