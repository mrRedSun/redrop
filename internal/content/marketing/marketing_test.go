package marketing

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"testing"

	"github.com/mrRedSun/redrop/internal/config"
	"github.com/mrRedSun/redrop/internal/ids"
)

// The dashboard fixture shows each case the landing page talks about, with
// valid IDs, and the panel's artifact has its versions newest first.
func TestDashboardFixture(t *testing.T) {
	d := Load().Dashboard
	seen := map[string]bool{}
	for _, a := range d.Artifacts {
		if !ids.ValidID(a.ID) || seen[a.ID] {
			t.Errorf("artifact ID %q", a.ID)
		}
		seen[a.ID] = true
		if a.Kind == "html" && a.HasPassword {
			seen["password"] = true
		}
		if a.Kind == "tunnel" && a.Online {
			seen["online tunnel"] = true
		}
		if a.E2E {
			seen["e2e"] = true
		}
		if a.MaxViews == 5 && a.Views == 3 {
			seen["3 of 5 views"] = true
		}
		if a.Status == "expired" {
			seen["expired"] = true
		}
		if a.Kind == "review" {
			seen["review"] = true
		}
	}
	for _, c := range []string{"password", "online tunnel", "e2e", "3 of 5 views", "expired", "review"} {
		if !seen[c] {
			t.Errorf("no fixture artifact for %s", c)
		}
	}
	first := d.Artifacts[0]
	if first.MaxViews == 0 || !first.HasPassword || !first.ExpiresAt.After(d.Now) {
		t.Errorf("the panel's artifact needs a view limit, a password and a future expiry: %+v", first)
	}
	for i, v := range d.Versions {
		if v.Current != (i == 0) || (i > 0 && v.Number >= d.Versions[i-1].Number) || v.CreatedAt.After(d.Now) {
			t.Errorf("version %d: newest first, the first one current, none after now", v.Number)
		}
	}
	versions := map[int]bool{}
	for _, v := range d.Versions {
		versions[v.Number] = true
	}
	for _, c := range d.Comments {
		if !ids.ValidID(c.ID) || !versions[c.Version] || c.CreatedAt.After(d.Now) {
			t.Errorf("comment %q", c.ID)
		}
	}
}

// The guide names its diff by digest, as a published review does, and the
// replies are the generator's JSON.
func TestReviewFixture(t *testing.T) {
	f := Load()
	var guide struct {
		DiffSha256 string `json:"diffSha256"`
	}
	if err := json.Unmarshal([]byte(f.Guide), &guide); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256([]byte(f.Diff))
	if guide.DiffSha256 != hex.EncodeToString(sum[:]) {
		t.Fatal("guide.json does not name change.diff's digest")
	}
	var replies struct {
		Markdown  []struct{ Source, HTML string }
		Highlight []struct{ Language, Source string }
	}
	if err := json.Unmarshal(f.Replies, &replies); err != nil || len(replies.Markdown) == 0 || len(replies.Highlight) == 0 {
		t.Fatalf("replies.gen.json: %v", err)
	}
}

func TestPreviewImage(t *testing.T) {
	img := OG()
	if img.Width != 1200 || img.Height != 630 {
		t.Fatalf("og.png is %dx%d, want 1200x630", img.Width, img.Height)
	}
	if got, ok := Lookup(img.Path); !ok || len(got.Body) == 0 {
		t.Fatal("Lookup misses the image's own path")
	}
	for _, p := range []string{Prefix, Prefix + "og.png", img.Path + "/", "/favicon.ico"} {
		if _, ok := Lookup(p); ok {
			t.Errorf("Lookup(%q) found the image", p)
		}
	}
}

func TestExamplesCatalogMatchesConfig(t *testing.T) {
	cat := Load().Examples
	known := config.KnownMarketingExampleIDs()
	cats := map[string]bool{}
	for _, c := range cat.Categories {
		if c.ID == "" || c.Label == "" || cats[c.ID] {
			t.Errorf("bad category %+v", c)
		}
		cats[c.ID] = true
	}
	seen := map[string]bool{}
	for _, ex := range cat.Examples {
		if ex.ID == "" || ex.Title == "" || ex.Summary == "" || ex.Command == "" || ex.Badge == "" || ex.Lifetime == "" {
			t.Errorf("incomplete example %+v", ex)
		}
		if !cats[ex.Category] {
			t.Errorf("example %q references unknown category %q", ex.ID, ex.Category)
		}
		if seen[ex.ID] {
			t.Errorf("duplicate example id %q", ex.ID)
		}
		seen[ex.ID] = true
		isE2E, ok := known[ex.ID]
		if !ok {
			t.Errorf("example %q missing from config.KnownMarketingExampleIDs", ex.ID)
		}
		if (ex.Kind == "e2e") != isE2E {
			t.Errorf("example %q kind=%q disagrees with config e2e=%v", ex.ID, ex.Kind, isE2E)
		}
	}
	if len(seen) != len(known) {
		t.Errorf("catalog has %d examples, config knows %d", len(seen), len(known))
	}
}
