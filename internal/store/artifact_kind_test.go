package store

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/mrRedSun/redrop/internal/domain"
)

// TestArtifactKindMigration: a schema 12 database (what v0.2.0 writes)
// upgrades to artifacts.kind with every class read from the old rows, and
// its tunnels, created with a synthetic version, keep working beside tunnels
// created after the upgrade, which have none.
func TestArtifactKindMigration(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "t.db")
	old, err := sql.Open("sqlite", "file:"+path+"?_pragma=foreign_keys(1)")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := old.Exec(strings.Join(migrations[:12], ";\n") + `; PRAGMA user_version = 12;
		INSERT INTO users (id, username, display_name, password_hash, role, quota_bytes, created_at) VALUES ('u', 'alice', '', '', 'admin', 0, 1);
		INSERT INTO artifacts (id, slug, user_id, title, current_version, last_version, created_at, updated_at) VALUES ('plain', 'plain-s', 'u', 'plain', 2, 2, 1, 1);
		INSERT INTO versions (artifact_id, number, kind, size, files, created_at) VALUES ('plain', 1, 'bundle', 3, 1, 10), ('plain', 2, 'html', 3, 1, 20);
		INSERT INTO artifacts (id, slug, user_id, title, current_version, last_version, created_at, updated_at, e2e, e2e_key_check) VALUES ('e2e', 'e2e-s', 'u', 'secret', 1, 1, 1, 1, 1, 'kc');
		INSERT INTO versions (artifact_id, number, kind, size, files, created_at, e2e) VALUES ('e2e', 1, 'bundle', 3, 1, 10, 1);
		INSERT INTO artifacts (id, slug, user_id, title, current_version, last_version, created_at, updated_at) VALUES ('review', 'review-s', 'u', 'review', 1, 1, 1, 1);
		INSERT INTO versions (artifact_id, number, kind, size, files, created_at) VALUES ('review', 1, 'review', 3, 2, 10);
		INSERT INTO review_rounds (artifact_id, version, created_at) VALUES ('review', 1, 10);
		INSERT INTO artifacts (id, slug, user_id, title, current_version, last_version, created_at, updated_at) VALUES ('tunnel', 'tunnel-s', 'u', 'Tunnel', 1, 1, 5, 5);
		INSERT INTO versions (artifact_id, number, kind, size, files, created_at) VALUES ('tunnel', 1, 'tunnel', 0, 0, 5);
		INSERT INTO artifacts (id, slug, user_id, title, current_version, last_version, created_at, updated_at, revoked) VALUES ('revoked', 'revoked-s', 'u', 'Tunnel', 1, 1, 5, 5, 1);
		INSERT INTO versions (artifact_id, number, kind, size, files, created_at) VALUES ('revoked', 1, 'tunnel', 0, 0, 5);`); err != nil {
		t.Fatal(err)
	}
	old.Close()
	db, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var v int
	if err := db.DB.QueryRow(`PRAGMA user_version`).Scan(&v); err != nil || v != 13 {
		t.Fatalf("user_version %d %v", v, err)
	}

	want := map[string]struct {
		class domain.Class
		kind  domain.Kind
	}{
		"plain":   {domain.ClassPlain, domain.KindHTML},
		"e2e":     {domain.ClassE2E, domain.KindBundle},
		"review":  {domain.ClassReview, domain.KindReview},
		"tunnel":  {domain.ClassTunnel, domain.KindTunnel},
		"revoked": {domain.ClassTunnel, domain.KindTunnel},
	}
	for id, w := range want {
		a, err := db.Artifacts().ArtifactByID(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		if a.Class != w.class || a.Kind != w.kind {
			t.Errorf("%s: class %q kind %q, want %q %q", id, a.Class, a.Kind, w.class, w.kind)
		}
		served, err := db.Artifacts().ArtifactForServing(ctx, a.Slug)
		if err != nil || served.Class != w.class || served.Kind != w.kind {
			t.Errorf("%s served: %+v %v", id, served, err)
		}
	}
	legacy, err := db.Artifacts().ArtifactByID(ctx, "tunnel")
	if err != nil {
		t.Fatal(err)
	}
	if legacy.CurrentVersion != 1 || legacy.Versions != 1 || legacy.Published != ts(5) {
		t.Errorf("migrated tunnel: version %d of %d, published %v", legacy.CurrentVersion, legacy.Versions, legacy.Published)
	}

	// Both migrated tunnels count against the limit, the revoked one too.
	if _, err := db.Tunnels().CreateTunnel(ctx, &NewArtifact{UserID: "u", Title: "new"}, 2); !errors.Is(err, ErrTunnelLimit) {
		t.Fatalf("a third tunnel past a limit of 2: %v", err)
	}
	id, err := db.Tunnels().CreateTunnel(ctx, &NewArtifact{UserID: "u", Title: "new"}, 3)
	if err != nil {
		t.Fatal(err)
	}
	fresh, err := db.Artifacts().ArtifactByID(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	if fresh.Class != domain.ClassTunnel || fresh.Kind != domain.KindTunnel || fresh.CurrentVersion != 1 || fresh.LastVersion != 1 ||
		fresh.Versions != 0 || fresh.Size != 0 || fresh.Files != 0 || !fresh.Published.Equal(fresh.CreatedAt) {
		t.Errorf("new tunnel: %+v", fresh)
	}
	if rows, err := db.Artifacts().ListVersions(ctx, id); err != nil || len(rows) != 0 {
		t.Errorf("new tunnel versions: %v %v", rows, err)
	}
	if _, err := db.Tunnels().CreateTunnel(ctx, &NewArtifact{UserID: "u"}, 3); !errors.Is(err, ErrTunnelLimit) {
		t.Fatalf("new tunnels count too: %v", err)
	}
	for _, id := range []string{"tunnel", "revoked", id} {
		if err := db.Artifacts().DeleteArtifact(ctx, id); err != nil {
			t.Fatalf("delete %s: %v", id, err)
		}
	}
	if _, err := db.Tunnels().CreateTunnel(ctx, &NewArtifact{UserID: "u"}, 1); err != nil {
		t.Fatalf("deleted tunnels stop counting: %v", err)
	}

	// The class keeps reviews and other kinds apart, in both directions.
	bundle := &NewVersion{Kind: domain.KindBundle}
	if _, err := db.Artifacts().AddVersion(ctx, "plain", "u", reviewVersion(&ReviewPublish{ExpectCurrent: 2}), 0, 0); !errors.Is(err, ErrReviewKind) {
		t.Errorf("review on a plain artifact: %v", err)
	}
	if _, err := db.Artifacts().AddVersion(ctx, "review", "u", bundle, 0, 0); !errors.Is(err, ErrReviewKind) {
		t.Errorf("bundle on a review artifact: %v", err)
	}
	if n, err := db.Artifacts().AddVersion(ctx, "plain", "u", bundle, 0, 0); err != nil || n != 3 {
		t.Errorf("next plain version: %d %v", n, err)
	}
	if _, err := db.DB.Exec(`UPDATE artifacts SET kind = 'bundle' WHERE id = 'plain'`); err == nil {
		t.Error("artifacts.kind took a value outside its CHECK")
	}
}

// A new artifact takes its class from its first version.
func TestCreateArtifactClass(t *testing.T) {
	ctx := context.Background()
	db, user := reviewStore(t)
	html := &NewVersion{Kind: domain.KindHTML, Entry: "index.html", Files: []File{{Path: "index.html", Blob: "b", Size: 1, ContentType: "text/html"}}}
	encrypted := &NewVersion{Kind: domain.KindBundle, E2E: true, Files: []File{{Path: "o", Blob: "c", Size: 1, ContentType: "application/octet-stream"}}}
	cases := []struct {
		na    *NewArtifact
		v     *NewVersion
		class domain.Class
	}{
		{&NewArtifact{UserID: user}, html, domain.ClassPlain},
		{&NewArtifact{UserID: user, E2E: true, E2EKeyCheck: "kc"}, encrypted, domain.ClassE2E},
		{&NewArtifact{UserID: user}, reviewVersion(nil), domain.ClassReview},
	}
	for _, c := range cases {
		id, err := db.Artifacts().CreateArtifact(ctx, c.na, c.v, 0)
		if err != nil {
			t.Fatal(err)
		}
		a, err := db.Artifacts().ArtifactByID(ctx, id)
		if err != nil || a.Class != c.class {
			t.Errorf("%s: class %q %v", c.class, a.Class, err)
		}
	}
}

// PurgeArtifacts commits its delete only with every removed ID read: when
// reading one fails, nothing is deleted, so no artifact goes without the
// live-state notice its ID carries.
func TestPurgeArtifactsKeepsRowsWhenAnIDCannotBeRead(t *testing.T) {
	ctx := context.Background()
	db, user := reviewStore(t)
	past := time.Now().Add(-time.Hour)
	id, err := db.Artifacts().CreateArtifact(ctx, &NewArtifact{UserID: user, ExpiresAt: &past}, &NewVersion{Kind: domain.KindHTML}, 0)
	if err != nil {
		t.Fatal(err)
	}
	// SQLite lets a non-integer primary key be NULL: an expired row whose ID
	// cannot be scanned into a string.
	if _, err := db.DB.Exec(`INSERT INTO artifacts (id, slug, user_id, created_at, updated_at, expires_at) VALUES (NULL, 'null-id', ?, 1, 1, 1)`, user); err != nil {
		t.Fatal(err)
	}
	ids, err := db.Artifacts().PurgeArtifacts(ctx, 0, 0)
	if err == nil || ids != nil {
		t.Fatalf("PurgeArtifacts = %v, %v; want the scan error", ids, err)
	}
	if _, err := db.Artifacts().ArtifactByID(ctx, id); err != nil {
		t.Fatalf("the expired artifact was deleted without being reported: %v", err)
	}
	if _, err := db.DB.Exec(`DELETE FROM artifacts WHERE id IS NULL`); err != nil {
		t.Fatal(err)
	}
	if ids, err := db.Artifacts().PurgeArtifacts(ctx, 0, 0); err != nil || len(ids) != 1 || ids[0] != id {
		t.Fatalf("PurgeArtifacts = %v, %v", ids, err)
	}
}
