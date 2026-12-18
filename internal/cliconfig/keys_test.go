package cliconfig

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync"
	"testing"

	"github.com/mrRedSun/redrop/internal/client"
)

const testServer = "https://redrop.example.com"

func newTestKey(t *testing.T) client.E2EKey {
	t.Helper()
	k, err := client.NewE2EKey()
	if err != nil {
		t.Fatal(err)
	}
	return k
}

func requireUsageError(t *testing.T, err error) {
	t.Helper()
	var ue *UsageError
	if !errors.As(err, &ue) {
		t.Fatalf("error = %v (%T), want a *UsageError", err, err)
	}
}

func requireDirectoryNames(t *testing.T, dir string, want []string) {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	got := make([]string, 0, len(entries))
	for _, entry := range entries {
		got = append(got, entry.Name())
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("directory entries = %q, want %q", got, want)
	}
}

func TestKeyStoreRoundTripAndMode(t *testing.T) {
	dir := t.TempDir()
	ks := NewKeyStore(filepath.Join(dir, "config.json"))
	k := newTestKey(t)
	if _, ok, err := ks.Stored(testServer, "aaaaaaaaaaaaaaaa"); ok || err != nil {
		t.Fatalf("empty store: %v %v", ok, err)
	}
	if err := ks.Save(testServer, "aaaaaaaaaaaaaaaa", k); err != nil {
		t.Fatal(err)
	}
	if ks.Path() != filepath.Join(dir, "e2e-keys.json") {
		t.Fatalf("key store at %s, want next to the config", ks.Path())
	}
	got, ok, err := ks.Stored(testServer, "aaaaaaaaaaaaaaaa")
	if err != nil || !ok || got != k {
		t.Fatalf("stored key: %v %v", ok, err)
	}
	if _, ok, _ := ks.Stored("https://other.example.com", "aaaaaaaaaaaaaaaa"); ok {
		t.Fatal("a key was found for another server")
	}
	if runtime.GOOS != "windows" {
		info, err := os.Stat(ks.Path())
		if err != nil || info.Mode().Perm() != 0o600 {
			t.Fatalf("key store mode %v %v", info.Mode(), err)
		}
	}
	if err := ks.Forget(testServer, "aaaaaaaaaaaaaaaa"); err != nil {
		t.Fatal(err)
	}
	if _, ok, _ := ks.Stored(testServer, "aaaaaaaaaaaaaaaa"); ok {
		t.Fatal("forgotten key still stored")
	}
	if err := ks.Forget(testServer, "bbbbbbbbbbbbbbbb"); err != nil {
		t.Fatalf("forgetting an unknown key: %v", err)
	}
	requireDirectoryNames(t, dir, []string{"e2e-keys.json", "e2e-keys.json.lock"})
}

func TestKeyStoreRefusesSymlinks(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlinks need privileges on Windows")
	}
	dir := t.TempDir()
	ks := NewKeyStore(filepath.Join(dir, "config.json"))
	target := filepath.Join(dir, "elsewhere.json")
	if err := os.WriteFile(target, []byte(`{"version":1,"keys":{}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, ks.Path()); err != nil {
		t.Fatal(err)
	}
	_, _, err := ks.Stored(testServer, "aaaaaaaaaaaaaaaa")
	requireUsageError(t, err)
	requireUsageError(t, ks.Save(testServer, "aaaaaaaaaaaaaaaa", newTestKey(t)))
	if b, _ := os.ReadFile(target); string(b) != `{"version":1,"keys":{}}` {
		t.Fatalf("the link's target was written: %s", b)
	}
}

// The re-check of review 33 (n-2): a link at the lock's path is refused,
// and nothing is created where it points, by checks that hold on every
// platform (Unix also opens with O_NOFOLLOW).
func TestKeyStoreLockRefusesSymlinks(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlinks need privileges on Windows")
	}
	dir := t.TempDir()
	ks := NewKeyStore(filepath.Join(dir, "config.json"))
	target := filepath.Join(dir, "elsewhere")
	if err := os.Symlink(target, ks.Path()+".lock"); err != nil {
		t.Fatal(err)
	}
	requireUsageError(t, ks.Save(testServer, "aaaaaaaaaaaaaaaa", newTestKey(t)))
	if _, err := os.Lstat(target); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the lock created the link's target: %v", err)
	}
	if _, err := os.Lstat(ks.Path()); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("a key was saved without the lock: %v", err)
	}
}

// Concurrent shares each keep their key: writers take the lock.
func TestKeyStoreConcurrentWriters(t *testing.T) {
	ks := NewKeyStore(filepath.Join(t.TempDir(), "config.json"))
	const n = 12
	keys := make([]client.E2EKey, n)
	var wg sync.WaitGroup
	errs := make(chan error, n)
	for i := range keys {
		keys[i] = newTestKey(t)
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			errs <- ks.Save(testServer, fmt.Sprintf("artifact%08d", i), keys[i])
		}(i)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	for i, k := range keys {
		if got, ok, err := ks.Stored(testServer, fmt.Sprintf("artifact%08d", i)); err != nil || !ok || got != k {
			t.Fatalf("key %d lost: %v %v", i, ok, err)
		}
	}
}

// The lock is the operating system's: a held lock keeps a second writer
// out until it is released, and a lock file left by a writer that died
// holds nothing, so there is no stale lock to take over (review 33 m-B).
func TestKeyStoreLock(t *testing.T) {
	ks := NewKeyStore(filepath.Join(t.TempDir(), "config.json"))
	lock := ks.Path() + ".lock"
	if err := os.WriteFile(lock, nil, 0o600); err != nil { // left behind
		t.Fatal(err)
	}
	if err := ks.Save(testServer, "aaaaaaaaaaaaaaaa", newTestKey(t)); err != nil {
		t.Fatalf("a leftover lock file blocked the store: %v", err)
	}
	unlock, err := lockFile(lock)
	if err != nil {
		t.Fatal(err)
	}
	saved := make(chan error, 1)
	k := newTestKey(t)
	go func() { saved <- ks.Save(testServer, "bbbbbbbbbbbbbbbb", k) }()
	// The writer waits for the lock: it can't finish while it is held. Its
	// result arrives only after unlock, so this is not a timing assertion.
	select {
	case err := <-saved:
		t.Fatalf("a second writer got in while the lock was held: %v", err)
	default:
	}
	if _, ok, _ := ks.Stored(testServer, "bbbbbbbbbbbbbbbb"); ok {
		t.Fatal("a second writer wrote while the lock was held")
	}
	unlock()
	if err := <-saved; err != nil {
		t.Fatal(err)
	}
	if got, ok, err := ks.Stored(testServer, "bbbbbbbbbbbbbbbb"); err != nil || !ok || got != k {
		t.Fatalf("key after unlock: %v %v", ok, err)
	}
	if _, ok, _ := ks.Stored(testServer, "aaaaaaaaaaaaaaaa"); !ok {
		t.Fatal("the first key was lost")
	}
}

func TestKeyStoreDamaged(t *testing.T) {
	ks := NewKeyStore(filepath.Join(t.TempDir(), "config.json"))
	if err := os.WriteFile(ks.Path(), []byte("{not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := ks.Stored(testServer, "aaaaaaaaaaaaaaaa"); err == nil || !strings.Contains(err.Error(), "damaged") {
		t.Fatalf("damaged store: %v", err)
	}
	if err := ks.Save(testServer, "aaaaaaaaaaaaaaaa", newTestKey(t)); err == nil {
		t.Fatal("a damaged store was overwritten")
	}
}

func TestKeyFor(t *testing.T) {
	ks := NewKeyStore(filepath.Join(t.TempDir(), "config.json"))
	k := newTestKey(t)
	link := client.E2ELink("https://amber-otter-quilt-river.usercontent.example/", k)
	if got, from, err := ks.keyFor(testServer, link, "aaaaaaaaaaaaaaaa"); err != nil || got != k || from != "its link" {
		t.Fatalf("key from the link: %v", err)
	}
	_, _, err := ks.keyFor(testServer, "aaaaaaaaaaaaaaaa", "aaaaaaaaaaaaaaaa")
	requireUsageError(t, err)
	if !strings.Contains(err.Error(), "nothing was uploaded") {
		t.Fatalf("missing-key message: %v", err)
	}
	_, _, err = ks.keyFor(testServer, "https://amber-otter-quilt-river.usercontent.example/#k=broken", "aaaaaaaaaaaaaaaa")
	requireUsageError(t, err)
	if err := ks.Save(testServer, "aaaaaaaaaaaaaaaa", k); err != nil {
		t.Fatal(err)
	}
	if got, from, err := ks.keyFor(testServer, "aaaaaaaaaaaaaaaa", "aaaaaaaaaaaaaaaa"); err != nil || got != k || from != "this machine's key store" {
		t.Fatalf("key from the store: %v", err)
	}
}

func TestLinkFromStdin(t *testing.T) {
	if got, err := LinkFromStdin(strings.NewReader("never read"), "k2j4m9qx7d4a"); err != nil || got != "k2j4m9qx7d4a" {
		t.Errorf("a plain argument is returned as it is: %q %v", got, err)
	}
	if got, err := LinkFromStdin(strings.NewReader("  https://a.example/#k=abc \n"), "-"); err != nil || got != "https://a.example/#k=abc" {
		t.Errorf("stdin link: %q %v", got, err)
	}
	for _, in := range []string{"", "  \n", "one\ntwo\n", "one\r\ntwo"} {
		_, err := LinkFromStdin(strings.NewReader(in), "-")
		requireUsageError(t, err)
	}
	// Reading stops at 4096 bytes, so an endless stream can't exhaust memory.
	if got, err := LinkFromStdin(strings.NewReader(strings.Repeat("a", 10000)), "-"); err != nil || len(got) != 4096 {
		t.Errorf("oversized stdin: %d bytes, %v", len(got), err)
	}
}

func TestHeldKey(t *testing.T) {
	ks := NewKeyStore(filepath.Join(t.TempDir(), "config.json"))
	k := newTestKey(t)
	const id = "aaaaaaaaaaaaaaaa"
	if _, ok, err := ks.HeldKey(testServer, id, id); ok || err != nil {
		t.Fatalf("empty store: %v %v", ok, err)
	}
	link := client.E2ELink("https://amber-otter-quilt-river.usercontent.example/", k)
	if from, ok, err := ks.HeldKey(testServer, link, id); !ok || err != nil || from != "its link" {
		t.Fatalf("link key: %q %v %v", from, ok, err)
	}
	_, _, err := ks.HeldKey(testServer, "https://amber-otter-quilt-river.usercontent.example/#k=broken", id)
	requireUsageError(t, err)
	if err := ks.Save(testServer, id, k); err != nil {
		t.Fatal(err)
	}
	if from, ok, err := ks.HeldKey(testServer, id, id); !ok || err != nil || from != "this machine's key store" {
		t.Fatalf("stored key: %q %v %v", from, ok, err)
	}
}
