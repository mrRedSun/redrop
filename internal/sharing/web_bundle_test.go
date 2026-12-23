package sharing

import (
	"context"
	"encoding/json"
	"os"
	"testing"
)

// TestWebBundleArchive publishes the archive the dashboard's tar writer
// builds (web/apps/dashboard/src/features/artifacts/upload/tar.test.ts
// keeps testdata/web-bundle.tar.gz equal to its output): ustar entries, a
// prefix-split long path, and PAX paths for non-ASCII and unsplittable
// names must all pass the extractor and validator with their paths and
// sizes intact.
func TestWebBundleArchive(t *testing.T) {
	archive, err := os.ReadFile("testdata/web-bundle.tar.gz")
	if err != nil {
		t.Fatal(err)
	}
	manifest, err := os.ReadFile("testdata/web-bundle.json")
	if err != nil {
		t.Fatal(err)
	}
	var want []struct {
		Path string `json:"path"`
		Size int64  `json:"size"`
	}
	if err := json.Unmarshal(manifest, &want); err != nil {
		t.Fatal(err)
	}
	s, a := budgetService(t, 0, 1<<30)
	c := budgetContent(t, s, a, archive)
	c.Filename = "site"
	ctx := context.Background()
	art, err := s.Artifacts().Create(ctx, a, c, Settings{})
	if err != nil {
		t.Fatal(err)
	}
	if art.Title != "Web bundle" {
		t.Errorf("title %q, want the entry page's title", art.Title)
	}
	versions, err := s.Artifacts().Versions(ctx, a, art.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(versions) != 1 || versions[0].Entry != "index.html" {
		t.Fatalf("versions %+v, want one with entry index.html", versions)
	}
	files, err := s.Artifacts().Files(ctx, a, art.ID, 0)
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]int64{}
	for _, f := range files.Items {
		got[f.Path] = f.Size
	}
	if len(got) != len(want) {
		t.Errorf("got %d files %v, want %d", len(got), got, len(want))
	}
	for _, w := range want {
		if size, ok := got[w.Path]; !ok || size != w.Size {
			t.Errorf("%q: size %d (present %v), want %d", w.Path, size, ok, w.Size)
		}
	}
}
