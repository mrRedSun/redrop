package sharing

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"

	"github.com/mrRedSun/redrop/internal/store"
)

func TestListDirPage(t *testing.T) {
	s, actor := budgetService(t, 1<<20, 1<<20)
	ctx := context.Background()
	var files []store.File
	var want []DirEntry
	for i := range 205 {
		name := fmt.Sprintf("directory-%03d", i)
		files = append(files, store.File{Path: name + "/deep/one.txt", Size: 1}, store.File{Path: name + "/two.txt", Size: 2})
		want = append(want, DirEntry{Name: name, IsDir: true})
	}
	for i := range 205 {
		name := fmt.Sprintf("file-%03d", i)
		files = append(files, store.File{Path: name, Size: int64(i)})
		want = append(want, DirEntry{Name: name, Size: int64(i)})
	}
	id, err := s.db.Artifacts().CreateArtifact(ctx, &store.NewArtifact{UserID: actor.UserID}, &store.NewVersion{Kind: "bundle", Entry: "file-000", SPA: true, Files: files}, 0)
	if err != nil {
		t.Fatal(err)
	}
	snap := Snapshot{ArtifactID: id, Version: 1, Kind: "bundle", Entry: "file-000", SPA: true}
	var all []DirEntry
	cursor := ""
	var cursors []string
	for _, count := range []int{200, 200, 10} {
		page, err := s.Files().ListDirPage(ctx, snap, "", cursor)
		if err != nil || len(page.Entries) != count {
			t.Fatalf("page count=%d: %d entries, %v", count, len(page.Entries), err)
		}
		again, err := s.Files().ListDirPage(ctx, snap, "", cursor)
		if err != nil || !reflect.DeepEqual(again, page) {
			t.Fatalf("unstable cursor page: %v", err)
		}
		all = append(all, page.Entries...)
		cursor = page.NextCursor
		cursors = append(cursors, cursor)
	}
	if cursor != "" || !reflect.DeepEqual(all, want) {
		t.Fatalf("paging mismatch: got %d entries, cursor %q", len(all), cursor)
	}
	// Exactly one full page must not invent a next-page link.
	id2, err := s.db.Artifacts().CreateArtifact(ctx, &store.NewArtifact{UserID: actor.UserID}, &store.NewVersion{Kind: "bundle", Files: files[410:610]}, 0)
	if err != nil {
		t.Fatal(err)
	}
	page, err := s.Files().ListDirPage(ctx, Snapshot{ArtifactID: id2, Version: 1}, "", "")
	if err != nil || len(page.Entries) != 200 || page.NextCursor != "" {
		t.Fatalf("exact page: %d entries, cursor=%q err=%v", len(page.Entries), page.NextCursor, err)
	}

	page, err = s.Files().ListDirPage(ctx, snap, "directory-000/", "")
	if err != nil || !reflect.DeepEqual(page.Entries, []DirEntry{{Name: "deep", IsDir: true}, {Name: "two.txt", Size: 2}}) {
		t.Fatalf("non-immediate entries: %+v %v", page, err)
	}
	page, err = s.Files().ListDirPage(ctx, snap, "missing/", "")
	if err != nil || len(page.Entries) != 0 {
		t.Fatalf("missing directory: %+v %v", page, err)
	}

	// A cursor is tied to the exact snapshot and directory, not a bearer grant.
	for _, changed := range []Snapshot{{ArtifactID: id, Version: 2}, {ArtifactID: "another", Version: 1}} {
		if _, err := s.Files().ListDirPage(ctx, changed, "", cursors[0]); !errors.Is(err, ErrDirectoryCursor) {
			t.Fatalf("cross-snapshot cursor accepted: %v", err)
		}
	}
	if _, err := s.Files().ListDirPage(ctx, snap, "directory-000/", cursors[0]); !errors.Is(err, ErrDirectoryCursor) {
		t.Fatalf("cross-directory cursor accepted: %v", err)
	}
	for _, dir := range []string{"directory-000", "../", "/", "//other.example/", "a//", "__redrop/", "a\\b/"} {
		if _, err := s.Files().ListDirPage(ctx, snap, dir, ""); !errors.Is(err, ErrPreviewPath) {
			t.Errorf("invalid dir %q: %v", dir, err)
		}
	}
	for _, cursor := range []string{"!", "e30", strings.Repeat("a", 16385), cursors[0] + "=", base64.RawURLEncoding.EncodeToString([]byte(`{"scope":"x","name":"a","dir":true}`))} {
		if _, err := s.Files().ListDirPage(ctx, snap, "", cursor); !errors.Is(err, ErrDirectoryCursor) {
			t.Errorf("invalid cursor accepted: %v", err)
		}
	}
	key := directoryCursor{Scope: directoryScope(snap, ""), Name: "directory-199", IsDir: true}
	for _, name := range []string{"", "x/y", "x\\y", "a\x00", strings.Repeat("x", 1025)} {
		key.Name = name
		b, _ := json.Marshal(key)
		if _, err := s.Files().ListDirPage(ctx, snap, "", base64.RawURLEncoding.EncodeToString(b)); !errors.Is(err, ErrDirectoryCursor) {
			t.Errorf("invalid cursor name %q: %v", name, err)
		}
	}
	for _, data := range []string{
		`{"scope":"` + key.Scope + `","name":"x","dir":true,"extra":1}`,
		`{"scope":"` + key.Scope + `","name":"x","dir":true} {}`,
		`{"scope":"` + key.Scope + `","name":"x","name":"y","dir":true}`,
	} {
		if _, err := s.Files().ListDirPage(ctx, snap, "", base64.RawURLEncoding.EncodeToString([]byte(data))); !errors.Is(err, ErrDirectoryCursor) {
			t.Fatalf("noncanonical cursor accepted: %v", err)
		}
	}
	encrypted := snap
	encrypted.E2E = true
	if _, err := s.Files().ListDirPage(ctx, encrypted, "", ""); err == nil {
		t.Fatal("listed encrypted snapshot")
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := s.Files().ListDirPage(cancelled, snap, "", ""); err == nil {
		t.Fatal("cancellation swallowed")
	}
	if _, err := s.db.DB.Exec(`DROP TABLE files`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Files().ListDirPage(ctx, snap, "", ""); err == nil {
		t.Fatal("storage failure swallowed")
	}
}

func TestListDirPageCursorAllowsUnusualStoredNames(t *testing.T) {
	s, actor := budgetService(t, 1<<20, 1<<20)
	var files []store.File
	// Stored names are broader than browseable path names. Such a row must
	// never prevent a page cursor advancing to later entries.
	for i := range 199 {
		files = append(files, store.File{Path: fmt.Sprintf("a%03d", i)})
	}
	files = append(files, store.File{Path: "b%41"}, store.File{Path: "z-last"})
	id, err := s.db.Artifacts().CreateArtifact(context.Background(), &store.NewArtifact{UserID: actor.UserID}, &store.NewVersion{Kind: "bundle", Files: files}, 0)
	if err != nil {
		t.Fatal(err)
	}
	snap := Snapshot{ArtifactID: id, Version: 1}
	first, err := s.Files().ListDirPage(context.Background(), snap, "", "")
	if err != nil || first.NextCursor == "" {
		t.Fatalf("first page: %v", err)
	}
	second, err := s.Files().ListDirPage(context.Background(), snap, "", first.NextCursor)
	if err != nil || len(second.Entries) != 1 || second.Entries[0].Name != "z-last" {
		t.Fatalf("second page: %+v %v", second, err)
	}
}
