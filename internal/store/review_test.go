package store

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	_ "modernc.org/sqlite"

	"github.com/mrRedSun/redrop/internal/domain"
)

func reviewStore(t *testing.T) (*Store, string) {
	t.Helper()
	ctx := context.Background()
	db := openTestStore(t)
	u, err := createUser(ctx, db.DB, "owner", "", "", "user", 0)
	if err != nil {
		t.Fatal(err)
	}
	return db, u.ID
}

func reviewVersion(guard *ReviewPublish) *NewVersion {
	return &NewVersion{Kind: domain.KindReview, Review: guard, Files: []File{{Path: "guide.json", Blob: "g", Size: 1, ContentType: "application/json"}}}
}

func appendEvent(t *testing.T, db *Store, a *Artifact, version, expected int, id string, finishes bool) (int, error) {
	t.Helper()
	return db.Reviews().AppendReviewEvent(context.Background(), ReviewAppend{
		ArtifactID: a.ID, Version: version, AccessGen: a.AccessGen, ExpectedSeq: expected,
		EventID: id, RequestHash: "h-" + id, Type: "answer.set", At: time.Now(), Payload: []byte(`{"id":"` + id + `"}`), Finishes: finishes,
	})
}

func TestReviewRoundsFollowVersions(t *testing.T) {
	ctx := context.Background()
	db, user := reviewStore(t)
	id, err := db.Artifacts().CreateArtifact(ctx, &NewArtifact{UserID: user}, reviewVersion(nil), 0)
	if err != nil {
		t.Fatal(err)
	}
	r, err := db.Reviews().ReviewRound(ctx, id, 1)
	if err != nil || r.State != domain.ReviewOpen || r.LastSeq != 0 {
		t.Fatalf("first round: %+v %v", r, err)
	}
	// Both directions of the kind class, and the guard.
	if _, err := db.Artifacts().AddVersion(ctx, id, user, &NewVersion{Kind: domain.KindBundle}, 0, 0); !errors.Is(err, ErrReviewKind) {
		t.Fatalf("a bundle on a review artifact: %v", err)
	}
	if _, err := db.Artifacts().AddVersion(ctx, id, user, reviewVersion(&ReviewPublish{ExpectCurrent: 1}), 0, 0); !errors.Is(err, ErrReviewOpen) {
		t.Fatalf("over an open round without supersede: %v", err)
	}
	if _, err := db.Artifacts().AddVersion(ctx, id, user, reviewVersion(&ReviewPublish{ExpectCurrent: 2, Supersede: true}), 0, 0); !errors.Is(err, ErrStaleVersion) {
		t.Fatalf("a wrong expected version: %v", err)
	}
	if _, err := db.Artifacts().AddVersion(ctx, id, user, reviewVersion(nil), 0, 0); !errors.Is(err, ErrStaleVersion) {
		t.Fatalf("no guard: %v", err)
	}
	n, err := db.Artifacts().AddVersion(ctx, id, user, reviewVersion(&ReviewPublish{ExpectCurrent: 1, Supersede: true}), 0, 0)
	if err != nil || n != 2 {
		t.Fatalf("supersede: %d %v", n, err)
	}
	if r, _ := db.Reviews().ReviewRound(ctx, id, 1); r.State != domain.ReviewSuperseded || r.SupersededAt == nil {
		t.Fatalf("sealed round: %+v", r)
	}
	// Finish round 2, then supersede is refused and a plain publication works.
	a, _ := db.Artifacts().ArtifactByID(ctx, id)
	if _, err := appendEvent(t, db, a, 2, 0, "e1", true); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Artifacts().AddVersion(ctx, id, user, reviewVersion(&ReviewPublish{ExpectCurrent: 2, Supersede: true}), 0, 0); !errors.Is(err, ErrReviewFinished) {
		t.Fatalf("supersede of a finished round: %v", err)
	}
	if n, err := db.Artifacts().AddVersion(ctx, id, user, reviewVersion(&ReviewPublish{ExpectCurrent: 2}), 0, 0); err != nil || n != 3 {
		t.Fatalf("a new round after finish: %d %v", n, err)
	}
	// Rollback may not leave the open round 3; once it is sealed it may.
	if err := db.Artifacts().SetCurrentVersion(ctx, id, 2); !errors.Is(err, ErrReviewOpen) {
		t.Fatalf("rollback from an open round: %v", err)
	}
	if err := db.Artifacts().SetCurrentVersion(ctx, id, 3); err != nil {
		t.Fatalf("activating the current version is a no-op: %v", err)
	}
	// A non-review artifact can't take a review version.
	other, err := db.Artifacts().CreateArtifact(ctx, &NewArtifact{UserID: user}, &NewVersion{Kind: domain.KindHTML}, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Artifacts().AddVersion(ctx, other, user, reviewVersion(&ReviewPublish{ExpectCurrent: 1}), 0, 0); !errors.Is(err, ErrReviewKind) {
		t.Fatalf("a review on an html artifact: %v", err)
	}
	// Pruning and deletion take rounds, events and resolutions with them.
	if _, err := db.Artifacts().AddVersion(ctx, id, user, reviewVersion(&ReviewPublish{ExpectCurrent: 3, Supersede: true}), 0, 1); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Reviews().ReviewRound(ctx, id, 2); !errors.Is(err, ErrNotFound) {
		t.Fatalf("a pruned round: %v", err)
	}
	var events int
	db.DB.QueryRow(`SELECT count(*) FROM review_events WHERE artifact_id = ?`, id).Scan(&events)
	if events != 0 {
		t.Fatalf("pruned events remain: %d", events)
	}
	if err := db.Artifacts().DeleteArtifact(ctx, id); err != nil {
		t.Fatal(err)
	}
	var rounds int
	db.DB.QueryRow(`SELECT count(*) FROM review_rounds`).Scan(&rounds)
	if rounds != 0 {
		t.Fatalf("rounds outlive their artifact: %d", rounds)
	}
}

func TestAppendReviewEventChecksEverything(t *testing.T) {
	ctx := context.Background()
	db, user := reviewStore(t)
	id, err := db.Artifacts().CreateArtifact(ctx, &NewArtifact{UserID: user}, reviewVersion(nil), 0)
	if err != nil {
		t.Fatal(err)
	}
	a, _ := db.Artifacts().ArtifactByID(ctx, id)
	if seq, err := appendEvent(t, db, a, 1, 0, "e1", false); err != nil || seq != 1 {
		t.Fatalf("first event: %d %v", seq, err)
	}
	for name, tc := range map[string]struct {
		version, expected int
		id                string
		want              error
	}{
		"stale sequence": {1, 0, "e2", ErrStaleState},
		"duplicate id":   {1, 1, "e1", ErrEventTaken},
		"unknown round":  {7, 1, "e2", ErrNotFound},
	} {
		if _, err := appendEvent(t, db, a, tc.version, tc.expected, tc.id, false); !errors.Is(err, tc.want) {
			t.Errorf("%s: %v, want %v", name, err, tc.want)
		}
	}
	// A password change or rotation bumps the access generation.
	pw := "new"
	if err := db.Artifacts().UpdateArtifact(ctx, id, ArtifactUpdate{PasswordHash: &pw}); err != nil {
		t.Fatal(err)
	}
	if _, err := appendEvent(t, db, a, 1, 1, "e2", false); !errors.Is(err, ErrAccessChanged) {
		t.Fatalf("after a password change: %v", err)
	}
	a, _ = db.Artifacts().ArtifactByID(ctx, id)
	revoked := true
	db.Artifacts().UpdateArtifact(ctx, id, ArtifactUpdate{Revoked: &revoked})
	b, _ := db.Artifacts().ArtifactByID(ctx, id)
	if _, err := appendEvent(t, db, b, 1, 1, "e2", false); !errors.Is(err, ErrAccessChanged) {
		t.Fatalf("revoked: %v", err)
	}
	restored := false
	db.Artifacts().UpdateArtifact(ctx, id, ArtifactUpdate{Revoked: &restored})
	a, _ = db.Artifacts().ArtifactByID(ctx, id)
	past := time.Now().Add(-time.Minute)
	pp := &past
	db.Artifacts().UpdateArtifact(ctx, id, ArtifactUpdate{ExpiresAt: &pp})
	if _, err := appendEvent(t, db, a, 1, 1, "e2", false); !errors.Is(err, ErrAccessChanged) {
		t.Fatalf("expired: %v", err)
	}
	var none *time.Time
	db.Artifacts().UpdateArtifact(ctx, id, ArtifactUpdate{ExpiresAt: &none})
	if _, err := appendEvent(t, db, a, 1, 1, "e2", true); err != nil {
		t.Fatalf("finish: %v", err)
	}
	if _, err := appendEvent(t, db, a, 1, 2, "e3", false); !errors.Is(err, ErrRoundClosed) {
		t.Fatalf("after finish: %v", err)
	}
	r, _ := db.Reviews().ReviewRound(ctx, id, 1)
	if r.State != domain.ReviewFinished || r.LastSeq != 2 || r.FinishedAt == nil || r.EventBytes == 0 {
		t.Fatalf("finished round: %+v", r)
	}
	events, err := db.Reviews().ReviewEvents(ctx, id, 1, 1, 10)
	if err != nil || len(events) != 1 || events[0].Seq != 2 || events[0].EventID != "e2" {
		t.Fatalf("events after 1: %+v %v", events, err)
	}
	// Resolutions: only on a finished round, idempotent, clearable.
	at, err := db.Reviews().SetReviewResolution(ctx, id, 1, "c1", true)
	if err != nil || at == nil {
		t.Fatal(err)
	}
	again, _ := db.Reviews().SetReviewResolution(ctx, id, 1, "c1", true)
	if !again.Equal(*at) {
		t.Fatal("resolving twice keeps the first time")
	}
	if _, err := db.Reviews().SetReviewResolution(ctx, id, 1, "c1", false); err != nil {
		t.Fatal(err)
	}
	if got, _ := db.Reviews().ReviewResolutions(ctx, id, 1); len(got) != 0 {
		t.Fatalf("cleared resolution: %v", got)
	}
}

func TestResolutionNeedsAFinishedRound(t *testing.T) {
	ctx := context.Background()
	db, user := reviewStore(t)
	id, _ := db.Artifacts().CreateArtifact(ctx, &NewArtifact{UserID: user}, reviewVersion(nil), 0)
	if _, err := db.Reviews().SetReviewResolution(ctx, id, 1, "c1", true); !errors.Is(err, ErrNotFinished) {
		t.Fatalf("%v", err)
	}
}

// TestReviewMigration: a database at schema 11 upgrades to the review
// tables; its artifacts keep working and can't become reviews.
func TestReviewMigration(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "t.db")
	old, err := sql.Open("sqlite", "file:"+path+"?_pragma=foreign_keys(1)")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := old.Exec(strings.Join(migrations[:11], ";\n") + `; PRAGMA user_version = 11;
		INSERT INTO users (id, username, display_name, password_hash, role, quota_bytes, created_at) VALUES ('u', 'alice', '', '', 'admin', 0, 1);
		INSERT INTO artifacts (id, slug, user_id, title, current_version, last_version, created_at, updated_at) VALUES ('a', 's', 'u', 'old', 1, 1, 1, 1);
		INSERT INTO versions (artifact_id, number, kind, size, files, created_at) VALUES ('a', 1, 'bundle', 3, 1, 42);`); err != nil {
		t.Fatal(err)
	}
	old.Close()
	db, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var v int
	if err := db.DB.QueryRow(`PRAGMA user_version`).Scan(&v); err != nil || v != len(migrations) {
		t.Fatalf("user_version %d %v", v, err)
	}
	if _, err := db.Artifacts().AddVersion(ctx, "a", "u", reviewVersion(&ReviewPublish{ExpectCurrent: 1}), 0, 0); !errors.Is(err, ErrReviewKind) {
		t.Fatalf("an old bundle became a review: %v", err)
	}
	if n, err := db.Artifacts().AddVersion(ctx, "a", "u", &NewVersion{Kind: domain.KindBundle}, 0, 0); err != nil || n != 2 {
		t.Fatalf("an old bundle's next version: %d %v", n, err)
	}
	if err := db.Artifacts().SetCurrentVersion(ctx, "a", 1); err != nil {
		t.Fatalf("rollback of a non-review artifact: %v", err)
	}
}
