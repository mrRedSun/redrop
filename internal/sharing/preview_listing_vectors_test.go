package sharing

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"reflect"
	"strings"
	"testing"

	"github.com/mrRedSun/redrop/internal/store"
)

func expandListingNames(t *testing.T, items []json.RawMessage) []string {
	t.Helper()
	names := []string{}
	for _, item := range items {
		var name string
		if json.Unmarshal(item, &name) == nil {
			names = append(names, name)
			continue
		}
		var seq struct {
			Prefix, Suffix string
			Count, Width   int
		}
		if err := json.Unmarshal(item, &seq); err != nil {
			t.Fatal(err)
		}
		for i := range seq.Count {
			names = append(names, fmt.Sprintf("%s%0*d%s", seq.Prefix, seq.Width, i, seq.Suffix))
		}
	}
	return names
}

// The same cases run against the encrypted browser's listing.ts. Exercise
// real storage queries here, including README's ASCII fold and SQL ordering.
func TestBrowseListingVectors(t *testing.T) {
	data, err := os.ReadFile("testdata/browse-listings.json")
	if err != nil {
		t.Fatal(err)
	}
	var vectors struct {
		Cases []struct {
			Name, Dir      string
			Files, Entries []json.RawMessage
			Readme         *string
			Pages          []struct {
				Start, Count int
				Next         *int
			}
		}
	}
	if err := json.Unmarshal(data, &vectors); err != nil {
		t.Fatal(err)
	}
	for _, v := range vectors.Cases {
		t.Run(v.Name, func(t *testing.T) {
			s, actor := budgetService(t, 1<<20, 1<<20)
			ctx := context.Background()
			var files []store.File
			for i, name := range expandListingNames(t, v.Files) {
				files = append(files, store.File{Path: name, Size: int64(i + 1)})
			}
			id, err := s.db.Artifacts().CreateArtifact(ctx, &store.NewArtifact{UserID: actor.UserID}, &store.NewVersion{Kind: "bundle", Files: files}, 0)
			if err != nil {
				t.Fatal(err)
			}
			snap := Snapshot{ArtifactID: id, Version: 1, Kind: "bundle"}
			want := expandListingNames(t, v.Entries)
			cursor := ""
			for _, p := range v.Pages {
				page, err := s.Files().ListDirPage(ctx, snap, v.Dir, cursor)
				if err != nil {
					t.Fatal(err)
				}
				got := []string{}
				for _, e := range page.Entries {
					name := v.Dir + e.Name
					if e.IsDir {
						name += "/"
					} else {
						for _, f := range files {
							if f.Path == name && f.Size != e.Size {
								t.Fatalf("size mismatch for %s", name)
							}
						}
					}
					got = append(got, name)
				}
				if !reflect.DeepEqual(got, want[p.Start:p.Start+p.Count]) {
					t.Fatalf("page %d: %v, want %v", p.Start, got, want[p.Start:p.Start+p.Count])
				}
				if (page.NextCursor == "") != (p.Next == nil) {
					t.Fatalf("page %d next cursor mismatch", p.Start)
				}
				if p.Next != nil {
					if *p.Next != p.Start+p.Count {
						t.Fatal("invalid vector next offset")
					}
					after, err := decodeDirectoryCursor(directoryScope(snap, v.Dir), page.NextCursor)
					last := want[*p.Next-1]
					if err != nil || after.Name != strings.TrimSuffix(strings.TrimPrefix(last, v.Dir), "/") || after.IsDir != strings.HasSuffix(last, "/") {
						t.Fatalf("cursor does not identify entry %d", *p.Next-1)
					}
				}
				cursor = page.NextCursor
			}
			readme, err := s.Files().ReadmeFile(ctx, snap, v.Dir)
			if err != nil {
				t.Fatal(err)
			}
			if v.Readme == nil {
				if readme != nil {
					t.Fatalf("unexpected README %s", readme.Path)
				}
			} else if readme == nil || readme.Path != *v.Readme {
				t.Fatalf("README = %+v, want %s", readme, *v.Readme)
			}
		})
	}
}
