package cliconfig

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/mrRedSun/redrop/internal/client"
)

// End-to-end encrypted links on the command line (DESIGN.md "End-to-end
// encrypted links"): the local key store holds each artifact's link key, so
// update and watch can encrypt new versions.

// KeysPath is the key store, next to the config file at configPath.
func KeysPath(configPath string) string {
	return filepath.Join(filepath.Dir(configPath), "e2e-keys.json")
}

// KeyFile is the key store's content: link keys by server URL and artifact ID.
type KeyFile struct {
	Version int                          `json:"version"`
	Keys    map[string]map[string]string `json:"keys"`
}

// KeyStore is the key store file of one config directory.
type KeyStore struct {
	path string
	// Log receives the notices and warnings the store prints; nil means
	// os.Stderr at the time of the call.
	Log io.Writer
}

// NewKeyStore returns the key store that sits next to the config file.
func NewKeyStore(configPath string) *KeyStore {
	return &KeyStore{path: KeysPath(configPath)}
}

// Path is the key store's file.
func (s *KeyStore) Path() string { return s.path }

func (s *KeyStore) log() io.Writer {
	if s.Log != nil {
		return s.Log
	}
	return os.Stderr
}

// refuseKeysSymlink applies the config file's rule to the key store: it is
// never read or written through a symlink.
func refuseKeysSymlink(p string) error {
	if info, err := os.Lstat(p); err == nil && info.Mode()&os.ModeSymlink != 0 {
		return usagef("the key store %s is a symlink; pass --config with a real config directory", p)
	}
	return nil
}

// ReadKeys reads the key store at p. A missing file is an empty store.
func ReadKeys(p string) (KeyFile, error) {
	kf := KeyFile{Version: 1, Keys: map[string]map[string]string{}}
	if err := refuseKeysSymlink(p); err != nil {
		return kf, err
	}
	b, err := os.ReadFile(p)
	if errors.Is(err, fs.ErrNotExist) {
		return kf, nil
	}
	if err != nil {
		return kf, err
	}
	if err := json.Unmarshal(b, &kf); err != nil {
		return kf, fmt.Errorf("the key store %s is damaged: %w", p, err)
	}
	if kf.Keys == nil {
		kf.Keys = map[string]map[string]string{}
	}
	return kf, nil
}

// Stored returns the saved key of artifact id on server.
func (s *KeyStore) Stored(server, id string) (client.E2EKey, bool, error) {
	var k client.E2EKey
	kf, err := ReadKeys(s.path)
	if err != nil {
		return k, false, err
	}
	text, ok := kf.Keys[server][id]
	if !ok {
		return k, false, nil
	}
	k, err = client.ParseE2EKey(text)
	if err != nil {
		return k, false, fmt.Errorf("the key store %s has a damaged key for %s", s.path, id)
	}
	return k, true, nil
}

// change applies change to the key store under its lock and replaces the
// file atomically.
func (s *KeyStore) change(change func(kf *KeyFile)) error {
	p := s.path
	if err := refuseKeysSymlink(p); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		return err
	}
	unlock, err := lockFile(p + ".lock")
	if err != nil {
		return err
	}
	defer unlock()
	kf, err := ReadKeys(p)
	if err != nil {
		return err
	}
	change(&kf)
	b, err := json.MarshalIndent(kf, "", "  ")
	if err != nil {
		return err
	}
	return WritePrivateFile(p, append(b, '\n'))
}

// Save stores the key of artifact id on server.
func (s *KeyStore) Save(server, id string, key client.E2EKey) error {
	return s.change(func(kf *KeyFile) {
		if kf.Keys[server] == nil {
			kf.Keys[server] = map[string]string{}
		}
		kf.Keys[server][id] = key.String()
	})
}

// Forget removes the key of artifact id on server, if there is one.
func (s *KeyStore) Forget(server, id string) error {
	if _, ok, err := s.Stored(server, id); err != nil || !ok {
		return err
	}
	return s.change(func(kf *KeyFile) {
		delete(kf.Keys[server], id)
		if len(kf.Keys[server]) == 0 {
			delete(kf.Keys, server)
		}
	})
}

// A writer holds the key store's lock for milliseconds; lockWait only
// bounds a wait behind a stuck process.
const (
	lockWait = 10 * time.Second
	lockPoll = 50 * time.Millisecond
)

// errLocked means another holder has the lock (tryLock, per platform).
var errLocked = errors.New("locked")

// lockFile takes an exclusive OS lock (flock, or LockFileEx on Windows) on
// the file p, so concurrent shares don't lose each other's keys. The
// operating system drops it when the holder exits, so a crashed writer
// leaves no stale lock to take over. The file itself stays. A link at p is
// refused, so the lock never creates or holds a file the link names: Unix
// opens with O_NOFOLLOW, and the checks around the open hold everywhere.
func lockFile(p string) (func(), error) {
	refuse := func() error {
		return usagef("the key store's lock %s is not a regular file; remove it", p)
	}
	if fi, err := os.Lstat(p); err == nil && !fi.Mode().IsRegular() {
		return nil, refuse()
	}
	f, err := os.OpenFile(p, lockOpenFlags, 0o600)
	if err != nil {
		return nil, fmt.Errorf("the key store's lock %s: %w", p, err)
	}
	opened, err := f.Stat()
	named, lerr := os.Lstat(p)
	if err != nil || lerr != nil || !named.Mode().IsRegular() || !os.SameFile(opened, named) {
		f.Close()
		return nil, refuse()
	}
	deadline := time.Now().Add(lockWait)
	for {
		err := tryLock(f)
		if err == nil {
			return func() {
				unlock(f)
				f.Close()
			}, nil
		}
		if !errors.Is(err, errLocked) || time.Now().After(deadline) {
			f.Close()
			if errors.Is(err, errLocked) {
				return nil, fmt.Errorf("the key store is locked by another redrop command (%s)", p)
			}
			return nil, fmt.Errorf("lock the key store: %w", err)
		}
		time.Sleep(lockPoll)
	}
}

// keyFor returns the key of artifact id and where it came from: the full
// link given as ID|URL, else the key store.
func (s *KeyStore) keyFor(server, arg, id string) (client.E2EKey, string, error) {
	key, ok, err := client.E2EKeyFromLink(arg)
	if err != nil {
		return key, "", usagef("%v", err)
	}
	if ok {
		return key, "its link", nil
	}
	key, ok, err = s.Stored(server, id)
	if err != nil {
		return key, "", err
	}
	if !ok {
		return key, "", usagef("artifact %s is end-to-end encrypted and this machine has no key for it, so nothing was uploaded: "+
			"pass its full link on stdin (redrop update - PATH < link.txt) or publish from the machine that shared it", id)
	}
	return key, "this machine's key store", nil
}

// HeldKey reports whether this machine has a key for artifact id on server:
// in the full link given as arg, or in the key store. It says where.
func (s *KeyStore) HeldKey(server, arg, id string) (string, bool, error) {
	_, ok, err := client.E2EKeyFromLink(arg)
	if err != nil {
		return "", false, usagef("%v", err)
	}
	if ok {
		return "its link", true, nil
	}
	if _, ok, err = s.Stored(server, id); err != nil || !ok {
		return "", false, err
	}
	return "this machine's key store", true, nil
}

// VersionKey reads artifact id before update or watch prepares anything,
// so plaintext never leaves this machine for an end-to-end encrypted
// artifact. For such an artifact it returns its key, from the full link in
// arg or the key store, checked against the artifact; without one it
// refuses. insist (--e2e) only insists that the artifact is encrypted.
//
// The server's word that an artifact is not encrypted is not enough when
// this machine holds its key: a key means it was shared end-to-end
// encrypted, and a server that says otherwise is refused with nothing sent.
//
// Errors are returned as they are, for the caller to map to an exit code.
func (s *KeyStore) VersionKey(ctx context.Context, c *client.Client, arg, id string, insist bool) (*client.E2EKey, error) {
	a, err := c.GetArtifact(ctx, id)
	if err != nil {
		return nil, err
	}
	if !a.E2E {
		if from, ok, err := s.HeldKey(c.BaseURL, arg, id); err != nil {
			return nil, err
		} else if ok {
			return nil, fmt.Errorf("the server says artifact %s is not end-to-end encrypted, but %s has its key, so nothing was uploaded: "+
				"the server may be misconfigured or not the one the artifact was shared on", id, from)
		}
		if insist {
			return nil, usagef("artifact %s is not end-to-end encrypted: publish it without --e2e", id)
		}
		return nil, nil
	}
	key, from, err := s.keyFor(c.BaseURL, arg, id)
	if err != nil {
		return nil, err
	}
	if err := client.CheckE2EKey(a, key); err != nil {
		return nil, err
	}
	if !insist {
		fmt.Fprintf(s.log(), "redrop: artifact %s is end-to-end encrypted: encrypting with the key from %s\n", id, from)
	}
	s.Remember(c.BaseURL, id, key)
	return &key, nil
}

// Remember saves a key that worked, so later commands find it. A failure
// only warns: the key was valid for this command.
func (s *KeyStore) Remember(server, id string, key client.E2EKey) {
	if old, ok, err := s.Stored(server, id); err == nil && ok && old == key {
		return
	}
	if err := s.Save(server, id, key); err != nil {
		fmt.Fprintf(s.log(), "redrop: warning: could not save the key in %s: %v\n", s.path, err)
	}
}

// LinkFromStdin reads ID|URL from r (stdin) when the argument is "-", so a
// full link's key stays off the command line (shell history, process
// lists). Any other argument is returned as it is.
func LinkFromStdin(r io.Reader, arg string) (string, error) {
	if arg != "-" {
		return arg, nil
	}
	b, err := io.ReadAll(io.LimitReader(r, 4096))
	if err != nil {
		return "", usagef("read the link from stdin: %v", err)
	}
	link := strings.TrimSpace(string(b))
	if link == "" || strings.ContainsAny(link, "\n\r") {
		return "", usagef("stdin must hold one artifact ID or link")
	}
	return link, nil
}
