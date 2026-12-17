// Package blob is a content-addressed (SHA-256) file store.
package blob

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type Store struct {
	root string // <data>/blobs
	tmp  string // <data>/tmp
}

func New(dataDir string) (*Store, error) {
	s := &Store{root: filepath.Join(dataDir, "blobs"), tmp: filepath.Join(dataDir, "tmp")}
	for _, d := range []string{s.root, s.tmp} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			return nil, err
		}
	}
	return s, nil
}

func validHash(h string) bool {
	if len(h) != 64 {
		return false
	}
	_, err := hex.DecodeString(h)
	return err == nil && strings.ToLower(h) == h
}

func (s *Store) path(h string) string { return filepath.Join(s.root, h[:2], h[2:4], h) }

// ErrTooLarge is returned when a stream exceeds the given limit.
var ErrTooLarge = errors.New("content exceeds size limit")

// Put stores r and returns its hash and size. A non-negative limit caps the
// size (0 allows only empty content); a negative limit means unlimited.
func (s *Store) Put(r io.Reader, limit int64) (string, int64, error) {
	return s.put(r, limit, nil)
}

// PutTracked records only blobs newly installed by this attempt. Callers must
// serialize writes and GC until their database commit or rollback completes.
func (s *Store) PutTracked(r io.Reader, limit int64, created map[string]struct{}) (string, int64, error) {
	return s.put(r, limit, created)
}

func (s *Store) put(r io.Reader, limit int64, created map[string]struct{}) (string, int64, error) {
	f, err := os.CreateTemp(s.tmp, "blob-*")
	if err != nil {
		return "", 0, err
	}
	tmp := f.Name()
	defer os.Remove(tmp)
	h := sha256.New()
	src := r
	if limit >= 0 {
		src = io.LimitReader(r, limit+1)
	}
	n, err := io.Copy(io.MultiWriter(f, h), src)
	if err == nil && limit >= 0 && n > limit {
		err = ErrTooLarge
	}
	if err == nil {
		// The bytes reach the disk before the rename makes them visible
		// under their hash, so a crash never leaves a torn blob there.
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return "", 0, err
	}
	sum := hex.EncodeToString(h.Sum(nil))
	dst := s.path(sum)
	info, err := os.Stat(dst)
	if err == nil && info.Mode().IsRegular() && info.Size() == n {
		now := time.Now()
		os.Chtimes(dst, now, now) // protect from concurrent GC
		return sum, n, nil
	}
	existed := err == nil
	// No blob yet, or one whose size does not match its hash (torn by a
	// crash before writes were synced): install the synced copy over it.
	// Rename replaces the target atomically, so readers see the old file
	// or the new one, never a partial write.
	dir := filepath.Dir(dst)
	syncDirs := []string{dir}
	if _, err := os.Stat(dir); err != nil {
		// New fan-out directories must be durable too, or the blob could
		// vanish with them after the database already references it.
		syncDirs = append(syncDirs, filepath.Dir(dir), s.root)
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return "", 0, err
		}
	}
	if err := os.Chmod(tmp, 0o600); err != nil {
		return "", 0, err
	}
	if err := os.Rename(tmp, dst); err != nil {
		return "", 0, err
	}
	for _, d := range syncDirs {
		if err := syncDir(d); err != nil {
			return "", 0, err
		}
	}
	if created != nil && !existed {
		created[sum] = struct{}{}
	}
	return sum, n, nil
}

// syncDir makes a rename into dir durable.
func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	err = d.Sync()
	if cerr := d.Close(); err == nil {
		err = cerr
	}
	return err
}

// Remove deletes a known blob. Publication rollback holds the same exclusion
// as writes and GC and removes only newly created, unreferenced hashes.
func (s *Store) Remove(h string) error {
	if !validHash(h) {
		return fs.ErrInvalid
	}
	err := os.Remove(s.path(h))
	if os.IsNotExist(err) {
		return nil
	}
	return err
}

// Open returns the blob for reading.
func (s *Store) Open(h string) (*os.File, error) {
	if !validHash(h) {
		return nil, fs.ErrNotExist
	}
	return os.Open(s.path(h))
}

// GC removes blobs that are not referenced and older than minAge. A blob or
// directory that cannot be read or removed does not stop the walk; GC returns
// the failures joined (the first few, then a count).
func (s *Store) GC(referenced map[string]struct{}, minAge time.Duration) (removed int, freed int64, err error) {
	return s.gc(referenced, minAge, os.Remove)
}

// maxGCErrors bounds the failures GC reports individually.
const maxGCErrors = 8

// gc accepts a remove function so tests can reproduce filesystem failures as root.
func (s *Store) gc(referenced map[string]struct{}, minAge time.Duration, remove func(string) error) (removed int, freed int64, err error) {
	cutoff := time.Now().Add(-minAge)
	var errs []error
	failed := 0
	fail := func(err error) {
		if failed++; failed <= maxGCErrors {
			errs = append(errs, err)
		}
	}
	walkErr := filepath.WalkDir(s.root, func(p string, d fs.DirEntry, werr error) error {
		if werr != nil {
			fail(werr)
			return nil // skip what cannot be read; keep collecting elsewhere
		}
		if d.IsDir() {
			return nil
		}
		name := d.Name()
		if !validHash(name) {
			return nil
		}
		if _, ok := referenced[name]; ok {
			return nil
		}
		info, ierr := d.Info()
		if ierr != nil || info.ModTime().After(cutoff) {
			return nil
		}
		if err := remove(p); err != nil {
			if !os.IsNotExist(err) {
				fail(err)
			}
			return nil
		}
		removed++
		freed += info.Size()
		return nil
	})
	if walkErr != nil {
		fail(walkErr)
	}
	if failed > maxGCErrors {
		errs = append(errs, fmt.Errorf("%d more blob GC failures", failed-maxGCErrors))
	}
	return removed, freed, errors.Join(errs...)
}

// Usage returns the bytes stored on disk.
func (s *Store) Usage() (int64, error) {
	var total int64
	err := filepath.WalkDir(s.root, func(p string, d fs.DirEntry, werr error) error {
		if werr != nil || d.IsDir() {
			return werr
		}
		if info, err := d.Info(); err == nil {
			total += info.Size()
		}
		return nil
	})
	return total, err
}

// CleanTmp removes temporary files older than minAge.
func (s *Store) CleanTmp(minAge time.Duration) {
	entries, _ := os.ReadDir(s.tmp)
	cutoff := time.Now().Add(-minAge)
	for _, e := range entries {
		if info, err := e.Info(); err == nil && info.ModTime().Before(cutoff) {
			os.RemoveAll(filepath.Join(s.tmp, e.Name()))
		}
	}
}

// TempDir is where callers may stage temporary files.
func (s *Store) TempDir() string { return s.tmp }
