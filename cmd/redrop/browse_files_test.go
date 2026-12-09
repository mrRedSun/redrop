package main

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/mrRedSun/redrop/pkg/api"
)

// browseStatus is the status of the artifact's code browser root listing,
// fetched as the folder column does.
func (s *cliServer) browseStatus(t *testing.T, a *api.Artifact) int {
	t.Helper()
	slug, err := artifactSlug(a.URL)
	if err != nil {
		t.Fatal(err)
	}
	req, _ := http.NewRequest(http.MethodGet, s.url+"/__redrop/browse/?redrop-format=tree", nil)
	req.Host = slug + ".content.test"
	req.Header.Set("Sec-Fetch-Dest", "empty")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	return resp.StatusCode
}

func decodeArtifact(t *testing.T, out string) *api.Artifact {
	t.Helper()
	var a api.Artifact
	if err := json.Unmarshal([]byte(out), &a); err != nil {
		t.Fatalf("%v: %q", err, out)
	}
	return &a
}

// TestCLIBrowseFiles: share, set and update turn "Browse files" for a site
// on and off, info shows it, and the server follows at once.
func TestCLIBrowseFiles(t *testing.T) {
	s := newCLIServer(t)
	cfg := filepath.Join(t.TempDir(), "config.json")
	site := t.TempDir()
	os.WriteFile(filepath.Join(site, "index.html"), []byte("<p>site</p>"), 0o600)
	os.WriteFile(filepath.Join(site, "app.js.map"), []byte("{}"), 0o600)

	out, _, err := s.run(t, cfg, "", "share", site, "--json")
	if err != nil {
		t.Fatal(err)
	}
	a := decodeArtifact(t, out)
	if a.BrowseFiles || s.browseStatus(t, a) != http.StatusNotFound {
		t.Fatalf("a new site is browsable: setting %v", a.BrowseFiles)
	}
	if out, _, err = s.run(t, cfg, "", "set", a.ID, "--browse-files", "--json"); err != nil || !decodeArtifact(t, out).BrowseFiles {
		t.Fatalf("set --browse-files: %v %q", err, out)
	}
	if got := s.browseStatus(t, a); got != http.StatusOK {
		t.Fatalf("after set --browse-files: %d", got)
	}
	out, _, err = s.run(t, cfg, "", "info", a.ID)
	if err != nil || !strings.Contains(out, "browse files:") || !strings.Contains(out, "on (viewers can list every file, in every version)") {
		t.Fatalf("info: %v %q", err, out)
	}
	if out, _, err = s.run(t, cfg, "", "update", a.ID, site, "--no-browse-files", "--json"); err != nil || decodeArtifact(t, out).BrowseFiles {
		t.Fatalf("update --no-browse-files: %v %q", err, out)
	}
	if got := s.browseStatus(t, a); got != http.StatusNotFound {
		t.Fatalf("after update --no-browse-files: %d", got)
	}
	if out, _, _ = s.run(t, cfg, "", "info", a.ID); !strings.Contains(out, "off (only single files and folders without a start page)") {
		t.Fatalf("info when off: %q", out)
	}

	// A single file always has it: info says so instead of showing a switch.
	note := filepath.Join(t.TempDir(), "notes.txt")
	os.WriteFile(note, []byte("notes"), 0o600)
	if out, _, err = s.run(t, cfg, "", "share", note, "--json"); err != nil {
		t.Fatal(err)
	}
	if info, _, _ := s.run(t, cfg, "", "info", decodeArtifact(t, out).ID); !strings.Contains(info, "always on (a single file") {
		t.Fatalf("info of a single file: %q", info)
	}

	out, _, err = s.run(t, cfg, "", "share", site, "--browse-files", "--json")
	if err != nil {
		t.Fatal(err)
	}
	if b := decodeArtifact(t, out); !b.BrowseFiles || s.browseStatus(t, b) != http.StatusOK {
		t.Fatal("share --browse-files did not open the code browser")
	}

	// Conflicting flags and --e2e are refused before anything is sent.
	before := s.requests.mark()
	_, _, err = s.run(t, cfg, "", "set", a.ID, "--browse-files", "--no-browse-files")
	requireExitCode(t, err, exitUsage)
	_, _, err = s.run(t, cfg, "", "share", site, "--e2e", "--browse-files")
	requireExitCode(t, err, exitUsage)
	if !strings.Contains(err.Error(), "--browse-files is not available with --e2e") {
		t.Fatalf("e2e refusal: %v", err)
	}
	if sent := s.requests.since(before); sent != "" {
		t.Fatalf("refused commands sent requests:\n%s", sent)
	}
}
