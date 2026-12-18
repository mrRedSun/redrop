package store

import (
	"context"
	"errors"
	"path/filepath"
	"slices"
	"testing"
	"time"
)

func openTestStore(t *testing.T) *Store {
	t.Helper()
	db, err := Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

// ChangeUser and SetDisplayName write only their own fields: a change made
// to another field since the caller read the user is kept.
func TestUserWritesKeepOtherFields(t *testing.T) {
	ctx := context.Background()
	db := openTestStore(t)
	u, err := createUser(ctx, db.DB, "member", "Member", "", "admin", 100)
	if err != nil {
		t.Fatal(err)
	}
	// A suspension and demotion that another request made meanwhile.
	if _, err := db.DB.ExecContext(ctx, `UPDATE users SET disabled = 1, role = 'user' WHERE id = ?`, u.ID); err != nil {
		t.Fatal(err)
	}
	if err := db.Users().SetDisplayName(ctx, u.ID, "Renamed"); err != nil {
		t.Fatal(err)
	}
	quota := int64(500)
	got, err := db.Users().ChangeUser(ctx, u.ID, UserChange{QuotaBytes: &quota})
	if err != nil {
		t.Fatal(err)
	}
	if !got.Disabled || got.Role != "user" || got.DisplayName != "Renamed" || got.QuotaBytes != 500 {
		t.Fatalf("after field writes: %+v", got)
	}
	if err := db.Users().SetDisplayName(ctx, "missing", "x"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing user: %v", err)
	}
	if _, err := db.Users().ChangeUser(ctx, "missing", UserChange{QuotaBytes: &quota}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing user: %v", err)
	}
}

// ChangePassword replaces the hash only while it is still the one the
// caller checked and the caller's session exists; it ends the other
// sessions and deletes every token of the user.
func TestChangePasswordCompareAndSet(t *testing.T) {
	ctx := context.Background()
	db := openTestStore(t)
	u, err := createUser(ctx, db.DB, "member", "Member", "old", "user", 0)
	if err != nil {
		t.Fatal(err)
	}
	other, err := createUser(ctx, db.DB, "other", "Other", "x", "user", 0)
	if err != nil {
		t.Fatal(err)
	}
	for _, h := range []string{"keep", "elsewhere"} {
		if err := db.Users().CreateSession(ctx, h, u.ID, "password", time.Hour); err != nil {
			t.Fatal(err)
		}
	}
	t1, _ := db.Users().CreateToken(ctx, u.ID, "a", "rdp_a", "ha", nil)
	t2, _ := db.Users().CreateToken(ctx, u.ID, "b", "rdp_b", "hb", nil)
	if _, err := db.Users().CreateToken(ctx, other.ID, "c", "rdp_c", "hc", nil); err != nil {
		t.Fatal(err)
	}

	if _, err := db.Users().ChangePassword(ctx, u.ID, "stale", "next", "keep"); !errors.Is(err, ErrStale) {
		t.Fatalf("stale hash: %v", err)
	}
	if _, err := db.Users().ChangePassword(ctx, u.ID, "old", "next", "gone"); !errors.Is(err, ErrStale) {
		t.Fatalf("missing session: %v", err)
	}
	if got, _ := db.Users().UserByID(ctx, u.ID); got.PasswordHash != "old" {
		t.Fatalf("a refused change wrote %q", got.PasswordHash)
	}
	ids, err := db.Users().ChangePassword(ctx, u.ID, "old", "next", "keep")
	if err != nil {
		t.Fatal(err)
	}
	slices.Sort(ids)
	want := []string{t1.ID, t2.ID}
	slices.Sort(want)
	if !slices.Equal(ids, want) {
		t.Fatalf("deleted tokens %v, want %v", ids, want)
	}
	if got, _ := db.Users().UserByID(ctx, u.ID); got.PasswordHash != "next" {
		t.Fatalf("hash %q", got.PasswordHash)
	}
	if _, err := db.Users().SessionByHash(ctx, "keep"); err != nil {
		t.Fatal("the changing session ended")
	}
	if _, err := db.Users().SessionByHash(ctx, "elsewhere"); err == nil {
		t.Fatal("another session survived")
	}
	if _, err := db.Users().TokenByHash(ctx, "hc"); err != nil {
		t.Fatal("another user's token was deleted")
	}
}

// HasDir matches a directory exactly: case-sensitively, with LIKE's wildcard
// characters taken literally.
func TestHasDirIsExact(t *testing.T) {
	ctx := context.Background()
	db := openTestStore(t)
	u, err := createUser(ctx, db.DB, "member", "Member", "", "user", 0)
	if err != nil {
		t.Fatal(err)
	}
	files := []File{{Path: "Docs/readme.txt", Blob: "b"}, {Path: "a_b/x", Blob: "b"}, {Path: "index.html", Blob: "b"}}
	id, err := db.Artifacts().CreateArtifact(ctx, &NewArtifact{UserID: u.ID}, &NewVersion{Kind: "bundle", Files: files}, 0)
	if err != nil {
		t.Fatal(err)
	}
	for dir, want := range map[string]bool{"Docs/": true, "docs/": false, "DOCS/": false, "a_b/": true, "aXb/": false, "a%/": false, "index.html/": false} {
		if got, err := db.Artifacts().HasDir(ctx, id, 1, dir); err != nil || got != want {
			t.Errorf("HasDir(%q) = %v, %v; want %v", dir, got, err, want)
		}
	}
}
