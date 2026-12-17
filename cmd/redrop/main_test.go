package main

import (
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
)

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
		t.Errorf("directory entries = %q, want %q; temporary config leaked", got, want)
	}
}

// m-C: a symlinked config is refused rather than replaced. Replacing it
// would leave the old token in the link's target while reporting success.
func TestConfigSymlinkRefused(t *testing.T) {
	const original = `{"url":"https://redrop.example.com","token":"synthetic-old-token"}`
	for _, tc := range []struct {
		name     string
		args     []string
		dangling bool
	}{
		{"logout", []string{"logout"}, false},
		{"logout dangling", []string{"logout"}, true},
		{"login", []string{"login", "--url", "http://127.0.0.1:1", "--token", "rdp_synthetic"}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			p, target := filepath.Join(dir, "config.json"), filepath.Join(t.TempDir(), "target.json")
			if !tc.dangling {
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
			var err error
			out, _ := captureCLIOutput(t, func() {
				cmd := newRootCmd()
				cmd.SetArgs(append([]string{"--config", p}, tc.args...))
				err = cmd.Execute()
			})
			requireExitCode(t, err, exitUsage)
			if !strings.Contains(err.Error(), "is a symlink; pass --config with the real file") {
				t.Fatalf("error = %q; want the symlink refusal", err)
			}
			if out != "" {
				t.Errorf("refused command reported success: %q", out)
			}
			if info, err := os.Lstat(p); err != nil || info.Mode()&os.ModeSymlink == 0 {
				t.Errorf("config symlink was replaced: %v", err)
			}
			b, err := os.ReadFile(target)
			switch {
			case tc.dangling && !os.IsNotExist(err):
				t.Errorf("dangling symlink target was created: %v", err)
			case !tc.dangling && (err != nil || string(b) != original):
				t.Errorf("symlink target changed: %q, %v", b, err)
			}
			requireDirectoryNames(t, dir, []string{"config.json"})
		})
	}
}
