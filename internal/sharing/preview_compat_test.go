package sharing

import (
	"strings"
	"testing"

	"github.com/mrRedSun/redrop/internal/blob"
	"github.com/mrRedSun/redrop/internal/store"
)

func previewBlob(t *testing.T, s *Service, text string) *store.File {
	t.Helper()
	hash, size, err := s.blobs.Put(strings.NewReader(text), -1)
	if err != nil {
		t.Fatal(err)
	}
	return &store.File{Blob: hash, Size: size, Path: "source.txt", ContentType: "text/plain"}
}

func TestTextPreviewCompatibility(t *testing.T) {
	bs, err := blob.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{blobs: bs}
	ssr := DefaultSharePreviewPolicy().SSR
	for _, tt := range []struct {
		name, source, want string
		limit              int64
		truncated, ok      bool
	}{
		{"UTF8 boundary", "a€z", "a", 2, true, true},
		{"invalid at cap", "a\xffz", "", 2, false, false},
		{"NUL", "a\x00b", "", 10, false, false},
		{"empty", "", "", 10, false, true},
		{"SSR byte cap", strings.Repeat("a", int(ssr.Bytes)+1), strings.Repeat("a", int(ssr.Bytes)), 1 << 20, true, true},
		{"SSR line cap", strings.Repeat("a\n", ssr.Lines+1), strings.Repeat("a\n", ssr.Lines), 1 << 20, true, true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			text, truncated, ok := s.TextPreview(previewBlob(t, s, tt.source), tt.limit)
			if text != tt.want || truncated != tt.truncated || ok != tt.ok {
				t.Fatalf("text length=%d truncated=%v ok=%v; want length=%d truncated=%v ok=%v", len(text), truncated, ok, len(tt.want), tt.truncated, tt.ok)
			}
		})
	}
}
