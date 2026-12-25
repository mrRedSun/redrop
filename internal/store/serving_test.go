package store

import (
	"context"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/mrRedSun/redrop/internal/domain"
)

// ArtifactForServing returns exactly what ArtifactBySlug returns, apart from
// the totals over all retained versions, for every state and setting the
// content path decides on.
func TestArtifactForServingMatchesArtifactBySlug(t *testing.T) {
	ctx := context.Background()
	db, err := Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	u, err := createUser(ctx, db.DB, "alice", "Alice", "", "user", 0)
	if err != nil {
		t.Fatal(err)
	}
	version := func(kind domain.Kind, e2e bool, size int64) *NewVersion {
		return &NewVersion{Kind: kind, Entry: "index.html", SPA: kind == domain.KindBundle, E2E: e2e,
			Files: []File{{Path: "index.html", Blob: strings.Repeat("a", 64), Size: size, ContentType: "text/html"}}}
	}
	yes, no := true, false
	past, future := time.Now().Add(-time.Hour), time.Now().Add(time.Hour)
	create := func(na NewArtifact, v *NewVersion) string {
		t.Helper()
		na.UserID = u.ID
		id, err := db.Artifacts().CreateArtifact(ctx, &na, v, 0)
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	update := func(id string, up ArtifactUpdate) {
		t.Helper()
		if err := db.Artifacts().UpdateArtifact(ctx, id, up); err != nil {
			t.Fatal(err)
		}
	}

	cases := map[string]string{
		"active html":   create(NewArtifact{Title: "page"}, version(domain.KindHTML, false, 10)),
		"file":          create(NewArtifact{}, version(domain.KindFile, false, 3)),
		"bundle spa":    create(NewArtifact{BrowseFiles: true}, version(domain.KindBundle, false, 7)),
		"review":        create(NewArtifact{}, version(domain.KindReview, false, 5)),
		"password":      create(NewArtifact{PasswordHash: "$argon2id$x", MaxViews: 3}, version(domain.KindHTML, false, 1)),
		"expired":       create(NewArtifact{ExpiresAt: &past}, version(domain.KindHTML, false, 1)),
		"expiring":      create(NewArtifact{ExpiresAt: &future}, version(domain.KindHTML, false, 1)),
		"e2e":           create(NewArtifact{E2E: true, E2EKeyCheck: "check"}, version(domain.KindHTML, true, 2)),
		"viewer on":     create(NewArtifact{InfoButton: &yes, OldVersions: true, Feedback: true}, version(domain.KindHTML, false, 4)),
		"viewer off":    create(NewArtifact{InfoButton: &no}, version(domain.KindHTML, false, 4)),
		"revoked":       create(NewArtifact{}, version(domain.KindHTML, false, 1)),
		"admin revoked": create(NewArtifact{}, version(domain.KindHTML, false, 1)),
		"exhausted":     create(NewArtifact{MaxViews: 1}, version(domain.KindHTML, false, 1)),
		"many versions": create(NewArtifact{OldVersions: true}, version(domain.KindHTML, false, 100)),
	}
	tunnel, err := db.Tunnels().CreateTunnel(ctx, &NewArtifact{UserID: u.ID, TokenID: "", TokenName: "laptop"}, 5)
	if err != nil {
		t.Fatal(err)
	}
	cases["tunnel"] = tunnel
	update(cases["revoked"], ArtifactUpdate{Revoked: &yes})
	update(cases["admin revoked"], ArtifactUpdate{AdminRevoked: &yes})
	if ok, err := db.Views().ConsumeView(ctx, cases["exhausted"], "", ""); err != nil || !ok {
		t.Fatal(ok, err)
	}
	for range 2 {
		if _, err := db.Artifacts().AddVersion(ctx, cases["many versions"], u.ID, version(domain.KindHTML, false, 50), 0, 0); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Artifacts().SetCurrentVersion(ctx, cases["many versions"], 2); err != nil {
		t.Fatal(err)
	}

	for name, id := range cases {
		full, err := db.Artifacts().ArtifactByID(ctx, id)
		if err != nil {
			t.Fatal(name, err)
		}
		slim, err := db.Artifacts().ArtifactForServing(ctx, full.Slug)
		if err != nil {
			t.Fatal(name, err)
		}
		if slim.TotalSize != 0 || slim.Versions != 0 {
			t.Errorf("%s: serving lookup computed totals %d/%d", name, slim.TotalSize, slim.Versions)
		}
		want := *full
		want.TotalSize, want.Versions = 0, 0
		if !reflect.DeepEqual(*slim, want) {
			t.Errorf("%s: serving lookup differs\n got %+v\nwant %+v", name, *slim, want)
		}
		if now := time.Now(); slim.Status(now) != full.Status(now) {
			t.Errorf("%s: status %s != %s", name, slim.Status(now), full.Status(now))
		}
	}
	// The cases above cover every status.
	seen := map[domain.Status]bool{}
	for _, id := range cases {
		a, _ := db.Artifacts().ArtifactByID(ctx, id)
		seen[a.Status(time.Now())] = true
	}
	for _, st := range []domain.Status{domain.StatusActive, domain.StatusRevoked, domain.StatusExpired, domain.StatusExhausted} {
		if !seen[st] {
			t.Errorf("no case with status %s", st)
		}
	}
	if full, _ := db.Artifacts().ArtifactByID(ctx, cases["many versions"]); full.Versions != 3 || full.TotalSize != 200 || full.CurrentVersion != 2 {
		t.Errorf("owner totals = %d versions, %d bytes, current %d", full.Versions, full.TotalSize, full.CurrentVersion)
	}
	if _, err := db.Artifacts().ArtifactForServing(ctx, "amber-otter-quilt-river"); err != ErrNotFound {
		t.Errorf("unknown slug: %v, want ErrNotFound", err)
	}
}

// The serving query plan has no correlated subquery; the owner query has the
// two totals.
func TestArtifactForServingSkipsAggregates(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	plan := func(q string) string {
		rows, err := db.DB.Query(`EXPLAIN QUERY PLAN `+q+` WHERE a.slug = ?`, "x")
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		var b strings.Builder
		for rows.Next() {
			var id, parent, unused int
			var detail string
			if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
				t.Fatal(err)
			}
			b.WriteString(detail + "\n")
		}
		return b.String()
	}
	if p := plan(servingSelect); strings.Contains(p, "SUBQUERY") {
		t.Errorf("serving plan has a subquery:\n%s", p)
	}
	if p := plan(artifactSelect); strings.Count(p, "CORRELATED SCALAR SUBQUERY") != 2 {
		t.Errorf("owner plan should keep both totals:\n%s", p)
	}
}
