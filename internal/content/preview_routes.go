package content

import (
	"strings"

	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/internal/webcontract"
)

// The code browser's two routes. Which artifact-relative paths they may name,
// and how a path is escaped, is sharing's rule (sharing.ValidatePreviewPath);
// where the routes live is the contract's (webcontract.BrowsePath and
// SourcePath).

// previewRoute identifies redrop-owned preview destinations by their path
// prefix, never raw artifact routes. Access, version queries and selfRef stay
// with the handler.
type previewRoute string

const (
	browseRoute previewRoute = webcontract.BrowsePath // a directory listing or a file view
	sourceRoute previewRoute = webcontract.SourcePath // a file's text, for the page's script
)

// buildPreviewPath is the URL path of a decoded artifact path ("" is the root
// directory, other directories end in "/") on route, or an error when the
// path may not be named. sourceRoute requires a file.
func buildPreviewPath(route previewRoute, artifactPath string) (string, error) {
	if route != browseRoute && route != sourceRoute {
		return "", sharing.ErrPreviewPath
	}
	if err := sharing.ValidatePreviewPath(artifactPath); err != nil {
		return "", err
	}
	if route == sourceRoute && (artifactPath == "" || strings.HasSuffix(artifactPath, "/")) {
		return "", sharing.ErrPreviewPath
	}
	return string(route) + sharing.EscapeArtifactPath(artifactPath), nil
}

// parsePreviewPath validates an escaped URL path (URL.EscapedPath(), never
// the decoded path) and returns its route and the decoded artifact path that
// buildPreviewPath accepts.
func parsePreviewPath(escapedPath string) (previewRoute, string, error) {
	for _, route := range []previewRoute{browseRoute, sourceRoute} {
		tail, ok := strings.CutPrefix(escapedPath, string(route))
		if !ok {
			continue
		}
		decoded, err := sharing.UnescapeArtifactPath(tail)
		if err != nil {
			return "", "", err
		}
		if _, err := buildPreviewPath(route, decoded); err != nil {
			return "", "", err
		}
		return route, decoded, nil
	}
	return "", "", sharing.ErrPreviewPath
}
