package store

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestDirectoryPage(t *testing.T) {
	ctx := context.Background()
	db, err := Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	u, err := createUser(ctx, db.DB, "publisher", "", "", "user", 0)
	if err != nil {
		t.Fatal(err)
	}
	files := []File{
		{Path: "root.txt", Size: 10}, {Path: "Dir/z.txt", Size: 11}, {Path: "dir/a.txt", Size: 12},
		{Path: "dir/nested/x", Size: 13}, {Path: "100%/one", Size: 14}, {Path: "100x/two", Size: 15},
		{Path: "a_/one", Size: 16}, {Path: "ab/two", Size: 17}, {Path: "日本語/a", Size: 18},
		{Path: "dir0/not-child", Size: 19}, {Path: "dir/README.md", Size: 20},
		// A file and a directory may share a name; both are listed.
		{Path: "dup", Size: 21}, {Path: "dup/x", Size: 22},
	}
	// A single directory with more descendants than the legacy 5000 limit
	// must not hide a later sibling directory or file.
	for i := range 5100 {
		files = append(files, File{Path: fmt.Sprintf("aaa/deep/%05d.txt", i), Size: 1})
	}
	id, err := db.Artifacts().CreateArtifact(ctx, &NewArtifact{UserID: u.ID}, &NewVersion{Kind: "bundle", Files: files}, 0)
	if err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		dir  string
		want []DirectoryEntry
	}{
		{"", []DirectoryEntry{{"100%", true, 0}, {"100x", true, 0}, {"Dir", true, 0}, {"a_", true, 0}, {"aaa", true, 0}, {"ab", true, 0}, {"dir", true, 0}, {"dir0", true, 0}, {"dup", true, 0}, {"日本語", true, 0}, {"dup", false, 21}, {"root.txt", false, 10}}},
		{"dup/", []DirectoryEntry{{"x", false, 22}}},
		{"dir/", []DirectoryEntry{{"nested", true, 0}, {"README.md", false, 20}, {"a.txt", false, 12}}},
		{"Dir/", []DirectoryEntry{{"z.txt", false, 11}}},
		{"100%/", []DirectoryEntry{{"one", false, 14}}},
		{"a_/", []DirectoryEntry{{"one", false, 16}}},
		{"日本語/", []DirectoryEntry{{"a", false, 18}}},
		{"missing/", nil},
	} {
		t.Run(tt.dir, func(t *testing.T) {
			var all []DirectoryEntry
			var after *DirectoryEntry
			for i := 0; i < 20; i++ {
				page, err := db.Artifacts().DirectoryPage(ctx, id, 1, tt.dir, after, 2)
				if err != nil {
					t.Fatal(err)
				}
				if len(page) > 2 {
					t.Fatal("page limit exceeded")
				}
				if len(page) == 0 {
					break
				}
				all = append(all, page...)
				last := page[len(page)-1]
				after = &last
				if i == 19 {
					t.Fatal("cursor failed to advance")
				}
			}
			if !reflect.DeepEqual(all, tt.want) {
				t.Fatalf("got %+v, want %+v", all, tt.want)
			}
		})
	}
	for _, version := range []int{0, 2} {
		got, err := db.Artifacts().DirectoryPage(ctx, id, version, "", nil, 200)
		if err != nil || len(got) != 0 {
			t.Fatalf("version leak: %+v %v", got, err)
		}
	}
	got, err := db.Artifacts().DirectoryPage(ctx, "other", 1, "", nil, 200)
	if err != nil || len(got) != 0 {
		t.Fatalf("artifact leak: %+v %v", got, err)
	}
	if _, err := db.Artifacts().DirectoryPage(ctx, id, 1, "", nil, 0); err == nil {
		t.Fatal("accepted zero limit")
	}
	if _, err := db.Artifacts().DirectoryPage(ctx, id, 1, "", nil, -1); err == nil {
		t.Fatal("accepted negative limit")
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := db.Artifacts().DirectoryPage(cancelled, id, 1, "", nil, 200); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancellation swallowed: %v", err)
	}
	if _, err := db.DB.Exec(`DROP TABLE files`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Artifacts().DirectoryPage(ctx, id, 1, "", nil, 200); err == nil {
		t.Fatal("database failure swallowed")
	}
}

// A non-root listing must seek the primary key range, not test every path in
// the snapshot, so no new index is needed.
func TestDirectoryPageUsesPrimaryKeyRange(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	for dir, want := range map[string]string{"dir/": "path>? AND path<?", "": "(artifact_id=? AND version=?)"} {
		query, args := directoryPageQuery("a", 1, dir, false, false, "", 10)
		rows, err := db.DB.Query("EXPLAIN QUERY PLAN "+query, args...)
		if err != nil {
			t.Fatal(err)
		}
		var plan strings.Builder
		for rows.Next() {
			var id, parent, unused int
			var detail string
			if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
				t.Fatal(err)
			}
			plan.WriteString(detail + "\n")
		}
		rows.Close()
		if !strings.Contains(plan.String(), "SEARCH files USING INDEX sqlite_autoindex_files_1") || !strings.Contains(plan.String(), want) {
			t.Errorf("dir %q plan:\n%s", dir, plan.String())
		}
	}
}

func TestDirectoryUpperBound(t *testing.T) {
	for dir, want := range map[string]string{"a/": "a0", "a/b/": "a/b0", "日本語/": "日本語0"} {
		if got := directoryUpperBound(dir); got != want {
			t.Errorf("directoryUpperBound(%q) = %q, want %q", dir, got, want)
		}
	}
}
