package agentskill

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
)

// FS is the file-system surface the installer uses. OSFS is the real one;
// tests wrap it to inject failures. Paths are native, absolute paths.
type FS interface {
	Lstat(name string) (fs.FileInfo, error)
	Stat(name string) (fs.FileInfo, error)
	ReadDir(name string) ([]fs.DirEntry, error)
	Readlink(name string) (string, error)
	EvalSymlinks(name string) (string, error)
	// ReadFileNoFollow reads a regular file of at most limit bytes. It
	// refuses a symlink or any other non-regular file at name.
	ReadFileNoFollow(name string, limit int64) ([]byte, error)
	MkdirAll(name string, perm fs.FileMode) error
	MkdirTemp(dir, pattern string) (string, error)
	Mkdir(name string, perm fs.FileMode) error
	Chmod(name string, mode fs.FileMode) error
	// WriteNewFile creates name, which must not exist yet, with exactly
	// perm (regardless of the umask), writes data and syncs it.
	WriteNewFile(name string, data []byte, perm fs.FileMode) error
	Rename(oldpath, newpath string) error
	Remove(name string) error
	RemoveAll(name string) error
	Symlink(oldname, newname string) error
}

// errNotRegular reports a symlink or special file where a regular file was
// expected.
var errNotRegular = errors.New("not a regular file")

// errTooLarge reports a file over the read limit.
var errTooLarge = errors.New("file too large")

// OSFS is the operating system's file system.
type OSFS struct{}

func (OSFS) Lstat(name string) (fs.FileInfo, error)     { return os.Lstat(name) }
func (OSFS) Stat(name string) (fs.FileInfo, error)      { return os.Stat(name) }
func (OSFS) ReadDir(name string) ([]fs.DirEntry, error) { return os.ReadDir(name) }
func (OSFS) Readlink(name string) (string, error)       { return os.Readlink(name) }
func (OSFS) EvalSymlinks(name string) (string, error)   { return filepath.EvalSymlinks(name) }
func (OSFS) MkdirAll(name string, perm fs.FileMode) error {
	return os.MkdirAll(name, perm)
}
func (OSFS) MkdirTemp(dir, pattern string) (string, error) { return os.MkdirTemp(dir, pattern) }
func (OSFS) Mkdir(name string, perm fs.FileMode) error     { return os.Mkdir(name, perm) }
func (OSFS) Chmod(name string, mode fs.FileMode) error     { return os.Chmod(name, mode) }
func (OSFS) Rename(oldpath, newpath string) error          { return os.Rename(oldpath, newpath) }
func (OSFS) Remove(name string) error                      { return os.Remove(name) }
func (OSFS) RemoveAll(name string) error                   { return os.RemoveAll(name) }
func (OSFS) Symlink(oldname, newname string) error         { return os.Symlink(oldname, newname) }

// ReadFileNoFollow checks name with Lstat, opens it without following a
// final symlink where the platform allows (O_NOFOLLOW on Unix), and checks
// that the opened file is the one that was checked, as the key store's
// lock does.
func (OSFS) ReadFileNoFollow(name string, limit int64) ([]byte, error) {
	named, err := os.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !named.Mode().IsRegular() {
		return nil, fmt.Errorf("%s: %w", name, errNotRegular)
	}
	f, err := os.OpenFile(name, readNoFollowFlags, 0)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	opened, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if !opened.Mode().IsRegular() || !os.SameFile(named, opened) {
		return nil, fmt.Errorf("%s: %w", name, errNotRegular)
	}
	b, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) > limit {
		return nil, fmt.Errorf("%s: %w (over %d bytes)", name, errTooLarge, limit)
	}
	return b, nil
}

// WriteNewFile creates a fresh file (O_EXCL, never through a link), sets
// its mode explicitly so the umask can't change it, and syncs the data.
func (OSFS) WriteNewFile(name string, data []byte, perm fs.FileMode) error {
	f, err := os.OpenFile(name, writeNewFlags, perm)
	if err != nil {
		return err
	}
	if err := f.Chmod(perm); err != nil {
		f.Close()
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}
