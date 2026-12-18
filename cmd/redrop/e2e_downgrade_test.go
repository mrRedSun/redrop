package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/mrRedSun/redrop/internal/cliconfig"
	"github.com/mrRedSun/redrop/internal/client"
	"github.com/mrRedSun/redrop/pkg/api"
)

// A server that says an artifact is not end-to-end encrypted cannot make
// update or watch send plaintext while this machine holds the artifact's
// key, from its link or the key store: the CLI refuses with nothing sent.
func TestServerCannotDowngradeEncryptedUpdate(t *testing.T) {
	const id = "artifactidabcdef"
	const contentURL = "https://amber-otter-quilt-river.usercontent.example/"
	var unexpected atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		plain := api.Artifact{ID: id, URL: contentURL} // E2E false: the lie
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/api/v1/artifacts/"+id:
			json.NewEncoder(w).Encode(plain)
		case r.Method == http.MethodGet && r.URL.Path == "/api/v1/artifacts":
			json.NewEncoder(w).Encode(api.ArtifactList{Items: []api.Artifact{plain}})
		default:
			unexpected.Add(1)
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusTeapot)
		}
	}))
	defer srv.Close()
	key := newTestKey(t)
	link := client.E2ELink("https://redrop.example.com/e/amber-otter-quilt-river", key)
	page := writeCLIFile(t, t.TempDir(), "page.html", "<p>secret</p>")

	for _, tc := range []struct {
		name     string
		args     []string
		stdin    string
		storeKey bool
	}{
		{"update with a stored key", []string{"update", id, page}, "", true},
		{"update with the link on stdin", []string{"update", "-", page}, link, false},
		{"watch with a stored key", []string{"watch", id, page, "--debounce", "1ms"}, "", true},
		{"watch with the link on stdin", []string{"watch", "-", page, "--debounce", "1ms"}, link, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg := filepath.Join(t.TempDir(), "config.json")
			if tc.storeKey {
				if err := cliconfig.NewKeyStore(cfg).Save(srv.URL, id, key); err != nil {
					t.Fatal(err)
				}
			}
			ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
			defer cancel()
			args := append([]string{"-test.run=^TestCLIProcess$", "--", "--url", srv.URL, "--token", "rdp_test"}, tc.args...)
			cmd := exec.CommandContext(ctx, os.Args[0], args...)
			cmd.Env = append(os.Environ(), "REDROP_TEST_CLI_PROCESS=1", "REDROP_CONFIG="+cfg, "REDROP_URL=", "REDROP_TOKEN=")
			cmd.Stdin = strings.NewReader(tc.stdin)
			var stderr bytes.Buffer
			cmd.Stderr = &stderr
			err := cmd.Run()
			var exit *exec.ExitError
			if !errors.As(err, &exit) || exit.ExitCode() != exitGeneral {
				t.Fatalf("exit = %v; want %d; stderr=%s", err, exitGeneral, stderr.String())
			}
			if !strings.Contains(stderr.String(), "not end-to-end encrypted") || !strings.Contains(stderr.String(), "nothing was uploaded") {
				t.Fatalf("missing refusal: %s", stderr.String())
			}
			if strings.Contains(stderr.String(), key.String()) {
				t.Fatal("the refusal printed the key")
			}
		})
	}
	if n := unexpected.Load(); n != 0 {
		t.Fatalf("the CLI made %d requests beyond reading the artifact", n)
	}
}
