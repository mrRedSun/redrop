package sharing

import (
	"context"
	"errors"
	"path/filepath"
	"testing"

	"github.com/mrRedSun/redrop/internal/apperr"
	"github.com/mrRedSun/redrop/internal/store"
)

// Lookup reports a miss only for an artifact that does not exist; a failing
// database is an internal error, so the content host answers it without
// charging the visitor's miss budget.
func TestLookupSeparatesMissesFromStoreErrors(t *testing.T) {
	db, err := store.Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := testService()
	s.db = db
	ctx := context.Background()
	const slug = "s3eybdkc67r7zegmb7qbugpmvy" // well formed, never minted
	for _, malformed := range []string{"", "Not-A-Slug", slug + "!"} {
		if _, err := s.Access().Lookup(ctx, malformed); !apperr.Is(err, apperr.KindNotFound) {
			t.Errorf("Lookup(%q) = %v, want not found", malformed, err)
		}
	}
	if _, err := s.Access().Lookup(ctx, slug); !apperr.Is(err, apperr.KindNotFound) {
		t.Fatalf("unknown slug: %v, want not found", err)
	}
	if _, err := db.DB.Exec(`ALTER TABLE artifacts RENAME TO artifacts_unavailable`); err != nil {
		t.Fatal(err)
	}
	_, err = s.Access().Lookup(ctx, slug)
	if !apperr.Is(err, apperr.KindInternal) {
		t.Fatalf("store failure: %v, want internal", err)
	}
	if errors.Is(err, store.ErrNotFound) {
		t.Fatal("a store failure was reported as a missing artifact")
	}
}
