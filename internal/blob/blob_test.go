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
	removed, freed, err := s.gc(nil, 0, func(path string) error {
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
	removed, freed, err := s.gc(nil, 0, func(path string) error {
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
