package app

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/mrRedSun/redrop/internal/client"
	"github.com/mrRedSun/redrop/pkg/api"
)

// TestBrowseFilesOwnerAPI: browse_files is off for a new artifact, stored on
// create and PATCH, and reported in the owner's and admin's views; the code
// browser follows the stored value on the next request.
func TestBrowseFilesOwnerAPI(t *testing.T) {
	h := newHarness(t)
	c := client.New(h.srv.URL, h.setupAdmin())
	ctx := context.Background()
	site := t.TempDir()
	os.WriteFile(filepath.Join(site, "index.html"), []byte("<p>site</p>"), 0o600)
	os.WriteFile(filepath.Join(site, "app.js.map"), []byte("{}"), 0o600)
	tree := func(a *api.Artifact) int {
		resp, _ := h.page("GET", a.URL, "/__redrop/browse/?redrop-format=tree", map[string]string{"Sec-Fetch-Dest": "empty"})
		return resp.StatusCode
	}

	a, err := c.Share(ctx, &client.Source{Path: site}, client.PublishOptions{}, nil)
	if err != nil || a.BrowseFiles || tree(a) != http.StatusNotFound {
		t.Fatalf("new site: %v browse %v", err, a.BrowseFiles)
	}
	on, off := true, false
	if a, err = c.UpdateArtifact(ctx, a.ID, &api.UpdateArtifactRequest{BrowseFiles: &on}); err != nil || !a.BrowseFiles || tree(a) != http.StatusOK {
		t.Fatalf("PATCH on: %v %+v", err, a)
	}
	// An unrelated PATCH keeps it.
	title := "renamed"
	if a, err = c.UpdateArtifact(ctx, a.ID, &api.UpdateArtifactRequest{Title: &title}); err != nil || !a.BrowseFiles {
		t.Fatalf("unrelated PATCH: %v %+v", err, a)
	}
	if got, err := c.GetArtifact(ctx, a.ID); err != nil || !got.BrowseFiles {
		t.Fatalf("GET: %v %+v", err, got)
	}
	r := h.do("GET", "/api/v1/admin/artifacts", nil, false)
	if b := body(r); !strings.Contains(b, `"browse_files":true`) {
		t.Fatalf("admin listing: %s", b)
	}
	if a, err = c.UpdateArtifact(ctx, a.ID, &api.UpdateArtifactRequest{BrowseFiles: &off}); err != nil || a.BrowseFiles || tree(a) != http.StatusNotFound {
		t.Fatalf("PATCH off: %v %+v", err, a)
	}

	b, err := c.Share(ctx, &client.Source{Path: site}, client.PublishOptions{BrowseFiles: true}, nil)
	if err != nil || !b.BrowseFiles || tree(b) != http.StatusOK {
		t.Fatalf("create with browse_files: %v %+v", err, b)
	}
	// A single file is browsable with the setting off.
	f := shareFile(t, c, "notes.txt", "hello", client.PublishOptions{})
	if f.BrowseFiles || tree(f) != http.StatusOK {
		t.Fatalf("single file: %+v", f)
	}
}
