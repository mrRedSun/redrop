package sharing

import (
	"context"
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

// TestPreviewTextService covers the file and browse pages' SSR read through
// the service: the policy's caps and the explicit empty and binary states.
func TestPreviewTextService(t *testing.T) {
	bs, err := blob.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{&core{blobs: bs}}
	ssr := DefaultSharePreviewPolicy().SSR
	for _, tt := range []struct {
		name, source, want string
		state              PreviewState
		truncated          bool
	}{
		{"text", "a€z\r\n", "a€z\r\n", PreviewText, false},
		{"invalid UTF-8", "a\xffz", "", PreviewBinary, false},
		{"NUL", "a\x00b", "", PreviewBinary, false},
		{"empty", "", "", PreviewEmpty, false},
		{"SSR byte cap", strings.Repeat("a", int(ssr.Bytes)+1), strings.Repeat("a", int(ssr.Bytes)), PreviewText, true},
		{"SSR line cap", strings.Repeat("a\n", ssr.Lines+1), strings.Repeat("a\n", ssr.Lines), PreviewText, true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got, err := s.Files().PreviewText(context.Background(), previewBlob(t, s, tt.source))
			if err != nil {
				t.Fatal(err)
			}
			if got.Text != tt.want || got.State != tt.state || got.Truncated != tt.truncated {
				t.Fatalf("text length=%d state=%q truncated=%v; want length=%d state=%q truncated=%v", len(got.Text), got.State, got.Truncated, len(tt.want), tt.state, tt.truncated)
			}
		})
	}
}
