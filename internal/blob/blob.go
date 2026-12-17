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
	"sync"
	"time"
)

type Store struct {
	root string // <data>/blobs
	tmp  string // <data>/tmp

	// mu orders each blob's install or reuse (put) against its removal
	// (Remove, GC), so a sweep never deletes a blob a publication has just
	// reused: GC re-reads the modification time under mu before removing,
	// and a reuse refreshes it under mu. It is held for one file at a time,
	// never across a walk. It also guards the usage fields.
	mu        sync.Mutex
	usedKnown bool      // used is a measured total, kept current by deltas
	used      int64     // bytes on disk under root
	usedAt    time.Time // when used was last measured by a full walk

	walking sync.Mutex // one usage walk at a time
}

// usageMaxAge bounds how long Usage trusts its running total before it
// measures again. GC measures as it sweeps, so with the hourly GC a stats
// request seldom walks the store itself.
const usageMaxAge = 6 * time.Hour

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

// PutTracked records only blobs newly installed by this attempt. Callers
// must serialize their writes, rollback and GC's reference snapshot until
// their database commit or rollback completes (see GCBefore).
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
	s.mu.Lock()
	info, err := os.Stat(dst)
	if err == nil && info.Mode().IsRegular() && info.Size() == n {
		// Reuse: a fresh modification time keeps a concurrent GC sweep from
		// removing it. If the time cannot be set, reinstall the copy below,
		// which refreshes it too.
		now := time.Now()
		if os.Chtimes(dst, now, now) == nil {
			s.mu.Unlock()
			return sum, n, nil
		}
	}
	existed := err == nil
	var replaced int64
	if existed {
		replaced = info.Size()
	}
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
			s.mu.Unlock()
			return "", 0, err
		}
	}
	if err := os.Chmod(tmp, 0o600); err != nil {
		s.mu.Unlock()
		return "", 0, err
	}
	if err := os.Rename(tmp, dst); err != nil {
		s.mu.Unlock()
		return "", 0, err
	}
	s.addUsageLocked(n - replaced)
	s.mu.Unlock()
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
	s.mu.Lock()
	defer s.mu.Unlock()
	p := s.path(h)
	info, err := os.Lstat(p)
	if os.IsNotExist(err) {
		return nil
	}
	err = os.Remove(p)
	if os.IsNotExist(err) {
		return nil
	}
	if err == nil && info != nil {
		s.addUsageLocked(-info.Size())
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
	return s.gc(referenced, time.Now().Add(-minAge), os.Remove)
}

// GCBefore removes blobs that are not referenced and were last written or
// reused before cutoff. It may run concurrently with puts, provided
// referenced was read while no put whose blob is still unreferenced was in
// flight, and cutoff is no later than that read: every blob a later put
// installs or reuses then has a modification time after cutoff, and the
// time is re-read under mu right before each removal.
func (s *Store) GCBefore(referenced map[string]struct{}, cutoff time.Time) (removed int, freed int64, err error) {
	return s.gc(referenced, cutoff, os.Remove)
}

// maxGCErrors bounds the failures GC reports individually.
const maxGCErrors = 8

// gc accepts a remove function so tests can reproduce filesystem failures as
// root. As it sweeps the whole store it also measures the bytes it keeps,
// which refreshes Usage.
func (s *Store) gc(referenced map[string]struct{}, cutoff time.Time, remove func(string) error) (removed int, freed int64, err error) {
	var errs []error
	failed := 0
	fail := func(err error) {
		if failed++; failed <= maxGCErrors {
			errs = append(errs, err)
		}
	}
	var kept int64
	walkErr := filepath.WalkDir(s.root, func(p string, d fs.DirEntry, werr error) error {
		if werr != nil {
			fail(werr)
			return nil // skip what cannot be read; keep collecting elsewhere
		}
		if d.IsDir() {
			return nil
		}
		info, ierr := d.Info()
		if ierr != nil {
			return nil // removed meanwhile
		}
		name := d.Name()
		_, ref := referenced[name]
		if !validHash(name) || ref || !info.ModTime().Before(cutoff) {
			kept += info.Size()
			return nil
		}
		size, gone, rerr := s.removeIfOld(p, cutoff, remove)
		switch {
		case rerr != nil:
			fail(rerr)
			kept += size
		case gone:
			removed++
			freed += size
		default:
			kept += size // reused since the walk read it
		}
		return nil
	})
	if walkErr != nil {
		fail(walkErr)
	}
	if failed > maxGCErrors {
		errs = append(errs, fmt.Errorf("%d more blob GC failures", failed-maxGCErrors))
	}
	if failed == 0 {
		s.setUsage(kept)
	}
	return removed, freed, errors.Join(errs...)
}

// removeIfOld removes the blob at p if, under mu, it is still older than
// cutoff. It reports the blob's size and whether this call removed it.
func (s *Store) removeIfOld(p string, cutoff time.Time, remove func(string) error) (size int64, gone bool, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	info, err := os.Lstat(p)
	if err != nil {
		return 0, false, nil // removed meanwhile
	}
	if !info.ModTime().Before(cutoff) {
		return info.Size(), false, nil
	}
	if err := remove(p); err != nil {
		if os.IsNotExist(err) {
			return 0, false, nil
		}
		return info.Size(), false, err
	}
	s.addUsageLocked(-info.Size())
	return info.Size(), true, nil
}

// Usage returns the bytes stored on disk. It answers from a running total
// (kept by puts, removals and GC sweeps) and walks the store only when no
// total was measured in the last usageMaxAge. Changes made while a walk runs
// can be off by those changes until the next measurement.
func (s *Store) Usage() (int64, error) {
	s.mu.Lock()
	if s.usedKnown && time.Since(s.usedAt) < usageMaxAge {
		defer s.mu.Unlock()
		return s.used, nil
	}
	s.mu.Unlock()
	s.walking.Lock()
	defer s.walking.Unlock()
	s.mu.Lock()
	if s.usedKnown && time.Since(s.usedAt) < usageMaxAge { // another walk just finished
		defer s.mu.Unlock()
		return s.used, nil
	}
	s.mu.Unlock()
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
	if err != nil {
		return 0, err
	}
	s.setUsage(total)
	return total, nil
}

// setUsage records a measured total.
func (s *Store) setUsage(total int64) {
	s.mu.Lock()
	s.used, s.usedKnown, s.usedAt = total, true, time.Now()
	s.mu.Unlock()
}

// addUsageLocked applies a change to the running total; s.mu is held.
func (s *Store) addUsageLocked(delta int64) {
	if s.usedKnown {
		s.used += delta
	}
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
