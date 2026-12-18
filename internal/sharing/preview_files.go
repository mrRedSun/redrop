package sharing

import (
	"context"
	"errors"
	"strings"

	"github.com/mrRedSun/redrop/internal/apperr"
	"github.com/mrRedSun/redrop/internal/store"
	"github.com/mrRedSun/redrop/internal/webcontract"
)

// PreviewFile returns the stored file at a decoded artifact-relative path of a
// plaintext snapshot. It never resolves a bundle entry, index page or SPA
// fallback, and it propagates storage errors; a missing file is
// apperr.NotFound. Access and version checks belong to the caller.
func (s *Service) PreviewFile(ctx context.Context, snap Snapshot, p string) (*store.File, error) {
	if snap.E2E {
		return nil, apperr.NotFound("not found")
	}
	if err := ValidatePreviewPath(p); err != nil || p == "" || strings.HasSuffix(p, "/") {
		return nil, ErrPreviewPath
	}
	f, err := s.db.Artifacts().FileAt(ctx, snap.ArtifactID, snap.Version, p)
	if err != nil {
		return nil, mapStore(err)
	}
	return f, nil
}

// ReadmeFile chooses the README shown below a directory listing: exactly
// README.md, else the bytewise-first name that is README.md ignoring ASCII
// case, else exactly README.txt. It returns nil without error when there is
// none. Only dir's own files are considered; nothing else is fetched.
func (s *Service) ReadmeFile(ctx context.Context, snap Snapshot, dir string) (*store.File, error) {
	if snap.E2E {
		return nil, apperr.NotFound("not found")
	}
	if err := ValidatePreviewPath(dir); err != nil || (dir != "" && !strings.HasSuffix(dir, "/")) {
		return nil, ErrPreviewPath
	}
	lookups := []func() (*store.File, error){
		func() (*store.File, error) {
			return s.db.Artifacts().FileAt(ctx, snap.ArtifactID, snap.Version, dir+"README.md")
		},
		func() (*store.File, error) {
			return s.db.Artifacts().FileFold(ctx, snap.ArtifactID, snap.Version, dir, "readme.md")
		},
		func() (*store.File, error) {
			return s.db.Artifacts().FileAt(ctx, snap.ArtifactID, snap.Version, dir+"README.txt")
		},
	}
	for _, lookup := range lookups {
		f, err := lookup()
		if err == nil {
			return f, nil
		}
		if !errors.Is(err, store.ErrNotFound) {
			return nil, mapStore(err)
		}
	}
	return nil, nil
}

// MarkdownImages lists the snapshot's image files, at most MarkdownImages of
// them in bytewise order, so rendered Markdown shows only local images that
// exist. The browser never fetches a URL to find out.
func (s *Service) MarkdownImages(ctx context.Context, snap Snapshot) ([]string, error) {
	if snap.E2E {
		return nil, apperr.NotFound("not found")
	}
	paths, err := s.db.Artifacts().ImagePaths(ctx, snap.ArtifactID, snap.Version, DefaultSharePreviewPolicy().MarkdownImages)
	return paths, mapStore(err)
}

// IsMarkdownPath reports a file the code browser can render as Markdown.
func IsMarkdownPath(p string) bool {
	return webcontract.FileTypeForPath(p).Markdown
}

// OldVersionsOpen reports whether viewers may open a's older versions, so a
// version-pinned link can be offered.
func (s *Service) OldVersionsOpen(a *store.Artifact) bool { return s.oldVersionsOpen(a) }
