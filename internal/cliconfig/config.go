// Package cliconfig is the redrop command line's local state: the config
// file (server URL and API token), the precedence between flags, environment
// and that file, and the end-to-end key store next to it. It has no
// package-level state: every function takes the paths and settings it uses,
// so commands and tests are isolated from each other.
package cliconfig

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

// EnvConfig names the environment variable that overrides the default config
// file location (the --config flag overrides it in turn).
const EnvConfig = "REDROP_CONFIG"

// UsageError is a refusal caused by how the command was invoked or by the
// state of the local files (a symlinked config, a lock that is not a regular
// file). The command line maps it to its "usage" exit code.
type UsageError struct{ Msg string }

func (e *UsageError) Error() string { return e.Msg }

func usagef(format string, a ...any) error { return &UsageError{Msg: fmt.Sprintf(format, a...)} }

// File is the saved login.
type File struct {
	URL   string `json:"url"`
	Token string `json:"token"`
}

// Path returns the config file: flagValue (--config), else $REDROP_CONFIG,
// else redrop/config.json in the user's config directory.
func Path(flagValue string) string {
	if flagValue != "" {
		return flagValue
	}
	if p := os.Getenv(EnvConfig); p != "" {
		return p
	}
	dir, err := os.UserConfigDir()
	if err != nil {
		dir = filepath.Join(os.Getenv("HOME"), ".config")
	}
	return filepath.Join(dir, "redrop", "config.json")
}

// Load reads the config file at path. A missing or unreadable file is an
// empty configuration: the environment and flags can still supply one.
func Load(path string) File {
	var c File
	if b, err := os.ReadFile(path); err == nil {
		json.Unmarshal(b, &c)
	}
	return c
}

// RefuseSymlink stops login and logout before they change anything when the
// config file is a symlink. Save replaces the file atomically and never
// writes through a link, so the link's target would keep the old token while
// the command reported success.
func RefuseSymlink(path string) error {
	if info, err := os.Lstat(path); err == nil && info.Mode()&os.ModeSymlink != 0 {
		return usagef("the config file %s is a symlink; pass --config with the real file", path)
	}
	return nil
}

// Save writes c to path (mode 0600), creating its directory (0700).
func Save(path string, c File) error {
	if err := RefuseSymlink(path); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	b, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	// A fresh private inode avoids retaining permissive modes or following
	// destination symlinks. It sits beside the destination for atomic rename.
	return WritePrivateFile(path, append(b, '\n'))
}

// NormalizeURL reduces a server address to scheme://host, assuming https
// when no scheme is given.
func NormalizeURL(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", errors.New("empty URL")
	}
	if !strings.Contains(raw, "://") {
		raw = "https://" + raw
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") {
		return "", fmt.Errorf("invalid server URL %q", raw)
	}
	return u.Scheme + "://" + u.Host, nil
}

// WritePrivateFile replaces p with data through a fresh 0600 file in the
// same directory, never writing through a link at p. The config and the
// key store are both written this way.
func WritePrivateFile(p string, data []byte) error {
	f, err := os.CreateTemp(filepath.Dir(p), "."+filepath.Base(p)+".tmp-*")
	if err != nil {
		return err
	}
	defer func() {
		f.Close()
		os.Remove(f.Name())
	}()
	if err := f.Chmod(0o600); err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		return err
	}
	if err := f.Sync(); err != nil {
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(f.Name(), p)
}
