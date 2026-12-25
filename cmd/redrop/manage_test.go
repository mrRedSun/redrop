package main

import (
	"errors"
	"strings"
	"testing"
)

// artifactSlug names the slug of the argument an artifact command takes: an
// ID has none, and every link shape yields the slug the server knows. The
// argument first loses its "#..." part, as resolveID does, so a #k= key never
// reaches artifactSlug or the server.
func TestArtifactSlugShapes(t *testing.T) {
	for _, tc := range []struct {
		name     string
		arg      string
		wantSlug string // "" for an ID
		wantErr  bool
	}{
		{"artifact ID", "hoctdvkdnl33xpx3", "", false},
		{"artifact ID with surrounding space", " hoctdvkdnl33xpx3\n", "", false},
		{"four-word slug", "amber-otter-quilt-river", "amber-otter-quilt-river", false},
		{"legacy 26-character slug", "s3eybdkc67r7zegmb7qbugpmvy", "s3eybdkc67r7zegmb7qbugpmvy", false},
		{"full artifact URL", "https://amber-otter-quilt-river.usercontent.example/", "amber-otter-quilt-river", false},
		{"URL without scheme, with a path", "amber-otter-quilt-river.usercontent.example/docs/a.txt", "amber-otter-quilt-river", false},
		{"URL with port and upper case", "https://AMBER-otter-quilt-river.usercontent.example:8443/", "amber-otter-quilt-river", false},
		{"legacy slug URL", "http://s3eybdkc67r7zegmb7qbugpmvy.usercontent.example/", "s3eybdkc67r7zegmb7qbugpmvy", false},
		{"intake link /e/<slug>", "https://redrop.example.com/e/amber-otter-quilt-river", "amber-otter-quilt-river", false},
		{"intake link with trailing slash", "redrop.example.com/e/amber-otter-quilt-river/", "amber-otter-quilt-river", false},
		{"intake link with #k= key", "https://redrop.example.com/e/amber-otter-quilt-river#k=SECRETKEY", "amber-otter-quilt-river", false},
		{"artifact link with #k= key", "https://amber-otter-quilt-river.usercontent.example/#k=SECRETKEY", "amber-otter-quilt-river", false},
		{"ID with #k= key", "hoctdvkdnl33xpx3#k=SECRETKEY", "", false},
		{"ID with percent-encoded #k=", "hoctdvkdnl33xpx3%23k=SECRETKEY", "", true},
		{"ID with doubly encoded #k=", "hoctdvkdnl33xpx3%2523k=SECRETKEY", "", true},
		{"slug with percent-encoded #k=", "amber-otter-quilt-river%23k=SECRETKEY", "", true},
		{"link with percent-encoded #k=", "https://redrop.example.com/e/amber-otter-quilt-river%23k=SECRETKEY", "", true},
		{"ID followed by a key", "hoctdvkdnl33xpx3 SECRETKEY", "", true},
		{"three words", "amber-otter-quilt", "", true},
		{"five words", "https://amber-otter-quilt-river-stone.usercontent.example/", "", true},
		{"upper-case ID", "HOCTDVKDNL33XPX3", "", true},
		{"unrelated app path", "https://redrop.example.com/artifacts/abc", "", true},
		{"intake of a short slug", "https://redrop.example.com/e/amber-otter-quilt", "", true},
		{"empty", "", "", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := artifactSlug(withoutFragment(tc.arg))
			if tc.wantErr {
				var ee *exitError
				if !errors.As(err, &ee) || ee.code != exitUsage {
					t.Fatalf("error = %v, want a usage error", err)
				}
				if strings.Contains(err.Error(), "SECRETKEY") || strings.Contains(err.Error(), "%23") {
					t.Errorf("the error echoes its argument: %v", err)
				}
				return
			}
			if err != nil || got != tc.wantSlug {
				t.Errorf("artifactSlug = %q, %v; want %q", got, err, tc.wantSlug)
			}
		})
	}
}
