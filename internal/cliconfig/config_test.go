package cliconfig

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func requireSavedConfig(t *testing.T, p string, want File) {
	t.Helper()
	info, err := os.Lstat(p)
	if err != nil {
		t.Fatal(err)
	}
	if !info.Mode().IsRegular() {
		t.Errorf("saved config is not a regular file: %v", info.Mode())
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		t.Errorf("saved config mode = %04o, want 0600", info.Mode().Perm())
	}
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	var got File
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatal(err)
	}
	if got != want || !bytes.HasSuffix(b, []byte{'\n'}) {
		t.Error("saved config does not match or is missing its trailing newline")
	}
}

func TestPathPrecedence(t *testing.T) {
	t.Setenv(EnvConfig, "")
	t.Setenv("XDG_CONFIG_HOME", "/xdg")
	t.Setenv("HOME", "/home/tester")
	if runtime.GOOS == "linux" {
		if got, want := Path(""), filepath.Join("/xdg", "redrop", "config.json"); got != want {
			t.Errorf("default path = %q, want %q", got, want)
		}
	}
	t.Setenv(EnvConfig, "/env/config.json")
	if got := Path(""); got != "/env/config.json" {
		t.Errorf("$REDROP_CONFIG: %q", got)
	}
	if got := Path("/flag/config.json"); got != "/flag/config.json" {
		t.Errorf("--config must win over $REDROP_CONFIG: %q", got)
	}
}

// With REDROP_CONFIG set, the key store sits next to that file.
func TestKeysPathFollowsREDROPCONFIG(t *testing.T) {
	dir := t.TempDir()
	t.Setenv(EnvConfig, filepath.Join(dir, "sub", "c.json"))
	if got, want := KeysPath(Path("")), filepath.Join(dir, "sub", "e2e-keys.json"); got != want {
		t.Errorf("KeysPath = %q, want %q", got, want)
	}
	ks := NewKeyStore(Path(""))
	if err := ks.Save(testServer, "aaaaaaaaaaaaaaaa", newTestKey(t)); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "sub", "e2e-keys.json")); err != nil {
		t.Errorf("the key store is not next to $REDROP_CONFIG: %v", err)
	}
}

func TestLoadMissingAndDamaged(t *testing.T) {
	dir := t.TempDir()
	if got := Load(filepath.Join(dir, "missing.json")); got != (File{}) {
		t.Errorf("missing file: %+v", got)
	}
	p := filepath.Join(dir, "bad.json")
	os.WriteFile(p, []byte("{not json"), 0o600)
	if got := Load(p); got != (File{}) {
		t.Errorf("damaged file: %+v", got)
	}
}

func TestNormalizeURL(t *testing.T) {
	for in, want := range map[string]string{
		"redrop.example.com":              "https://redrop.example.com",
		"  https://redrop.example.com/x ": "https://redrop.example.com",
		"http://127.0.0.1:8080/":          "http://127.0.0.1:8080",
	} {
		if got, err := NormalizeURL(in); err != nil || got != want {
			t.Errorf("NormalizeURL(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	for _, in := range []string{"", "  ", "ftp://example.com", "https://"} {
		if _, err := NormalizeURL(in); err == nil {
			t.Errorf("NormalizeURL(%q) succeeded", in)
		}
	}
}

func TestSavePrivateAtomicReplacement(t *testing.T) {
	for _, name := range []string{"first creation", "existing 0644", "existing 0600"} {
		t.Run(name, func(t *testing.T) {
			p := filepath.Join(t.TempDir(), "new-directory", "config.json")
			var old *os.File
			const original = "{\"url\":\"https://old.example\",\"token\":\"synthetic-old-token\"}\n"
			if name != "first creation" {
				if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(p, []byte(original), 0o600); err != nil {
					t.Fatal(err)
				}
				mode := os.FileMode(0o600)
				if name == "existing 0644" {
					mode = 0o644
				}
				if err := os.Chmod(p, mode); err != nil {
					t.Fatal(err)
				}
				var err error
				old, err = os.Open(p)
				if err != nil {
					t.Fatal(err)
				}
				defer old.Close()
			}
			want := File{URL: "https://redrop.example.com", Token: "synthetic-new-token"}
			if err := Save(p, want); err != nil {
				t.Fatal(err)
			}
			requireSavedConfig(t, p, want)
			if old != nil {
				b, err := io.ReadAll(old)
				if err != nil {
					t.Fatal(err)
				}
				if string(b) != original {
					t.Error("existing config inode was overwritten instead of atomically replaced")
				}
			}
			// A later write, including logout, must replace even a 0600 file.
			current, err := os.Open(p)
			if err != nil {
				t.Fatal(err)
			}
			defer current.Close()
			before, err := os.ReadFile(p)
			if err != nil {
				t.Fatal(err)
			}
			want.Token = ""
			if err := Save(p, want); err != nil {
				t.Fatal(err)
			}
			requireSavedConfig(t, p, want)
			preserved, err := io.ReadAll(current)
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(preserved, before) {
				t.Error("subsequent config write overwrote the previous inode")
			}
			requireDirectoryNames(t, filepath.Dir(p), []string{"config.json"})
		})
	}
}

// A symlinked config is refused rather than replaced. Replacing it would
// leave the old token in the link's target while reporting success.
func TestSaveRefusesSymlink(t *testing.T) {
	const original = `{"url":"https://redrop.example.com","token":"synthetic-old-token"}`
	for _, dangling := range []bool{false, true} {
		name := "existing target"
		if dangling {
			name = "dangling"
		}
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			p, target := filepath.Join(dir, "config.json"), filepath.Join(t.TempDir(), "target.json")
			if !dangling {
				if err := os.WriteFile(target, []byte(original), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			if err := os.Symlink(target, p); err != nil {
				if runtime.GOOS == "windows" {
					t.Skipf("symlink unavailable: %v", err)
				}
				t.Fatal(err)
			}
			err := Save(p, File{URL: "https://redrop.example.com", Token: "synthetic-token"})
			requireUsageError(t, err)
			if !strings.Contains(err.Error(), "is a symlink; pass --config with the real file") {
				t.Fatalf("error = %q; want the symlink refusal", err)
			}
			requireUsageError(t, RefuseSymlink(p))
			if info, err := os.Lstat(p); err != nil || info.Mode()&os.ModeSymlink == 0 {
				t.Errorf("config symlink was replaced: %v", err)
			}
			b, err := os.ReadFile(target)
			switch {
			case dangling && !os.IsNotExist(err):
				t.Errorf("dangling symlink target was created: %v", err)
			case !dangling && (err != nil || string(b) != original):
				t.Errorf("symlink target changed: %q, %v", b, err)
			}
			requireDirectoryNames(t, dir, []string{"config.json"})
		})
	}
}

func TestSaveFailurePreservesDestination(t *testing.T) {
	t.Run("rename failure", func(t *testing.T) {
		dir := t.TempDir()
		p := filepath.Join(dir, "config.json")
		if err := os.Mkdir(p, 0o700); err != nil {
			t.Fatal(err)
		}
		marker := filepath.Join(p, "preserved")
		if err := os.WriteFile(marker, []byte("original"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := Save(p, File{Token: "synthetic-token"}); err == nil {
			t.Fatal("config write over a directory succeeded")
		}
		b, err := os.ReadFile(marker)
		if err != nil || string(b) != "original" {
			t.Fatalf("failed write damaged the destination: %v", err)
		}
		requireDirectoryNames(t, dir, []string{"config.json"})
		requireDirectoryNames(t, p, []string{"preserved"})
	})
	t.Run("parent creation failure", func(t *testing.T) {
		dir := t.TempDir()
		parent := filepath.Join(dir, "not-a-directory")
		if err := os.WriteFile(parent, []byte("original"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := Save(filepath.Join(parent, "config.json"), File{Token: "synthetic-token"}); err == nil {
			t.Fatal("config write below a regular file succeeded")
		}
		b, err := os.ReadFile(parent)
		if err != nil || string(b) != "original" {
			t.Fatalf("failed write damaged the parent: %v", err)
		}
		requireDirectoryNames(t, dir, []string{"not-a-directory"})
	})
}
