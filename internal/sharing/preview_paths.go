package sharing

import (
	"errors"
	"net/url"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/mrRedSun/redrop/pkg/api"
)

// PreviewRoute identifies only redrop-owned preview destinations, never raw
// artifact routes. Access, version queries and selfRef remain transport-owned.
type PreviewRoute string

const (
	BrowseRoute PreviewRoute = "browse"
	SourceRoute PreviewRoute = "source"
)

var ErrPreviewPath = errors.New("invalid preview path")

const maxPreviewArtifactPathBytes = 1024

// BuildPreviewPath escapes each segment of a decoded artifact-relative path.
// "" is the root directory; other directories end in "/". SourceRoute requires
// a file. A leading slash, dot/empty segments, backslashes, control characters
// and the reserved top-level namespace are rejected, never cleaned away.
// Encoding-looking names containing a literal %HH are rejected to avoid
// ambiguous second decoding. Other literal percent signs are supported.
// Raw artifact URLs and uploaded names are not changed by this policy.
func BuildPreviewPath(route PreviewRoute, artifactPath string) (string, error) {
	if route != BrowseRoute && route != SourceRoute {
		return "", ErrPreviewPath
	}
	if err := validatePreviewArtifactPath(artifactPath); err != nil {
		return "", err
	}
	if route == SourceRoute && (artifactPath == "" || strings.HasSuffix(artifactPath, "/")) {
		return "", ErrPreviewPath
	}
	segments := strings.Split(artifactPath, "/")
	for i, segment := range segments {
		segments[i] = url.PathEscape(segment)
	}
	return "/" + api.ReservedPrefix + "/" + string(route) + "/" + strings.Join(segments, "/"), nil
}

// ParsePreviewPath validates an escaped URL path, not URL.Path after decoding,
// nor a URL with query/fragment. HTTP adapters must pass URL.EscapedPath(). It
// returns the same decoded artifact-relative representation BuildPreviewPath
// accepts. A path is decoded exactly once. Encoded separators, malformed
// encodings and reserved-prefix escapes fail closed without path.Clean.
func ParsePreviewPath(escapedPath string) (PreviewRoute, string, error) {
	// At most three escaped bytes per decoded byte. Reject oversized input
	// before splitting or unescaping an untrusted request path.
	if len(escapedPath) > len("/"+api.ReservedPrefix+"/browse/")+3*maxPreviewArtifactPathBytes {
		return "", "", ErrPreviewPath
	}
	var route PreviewRoute
	var tail string
	for _, candidate := range []PreviewRoute{BrowseRoute, SourceRoute} {
		if rest, ok := strings.CutPrefix(escapedPath, "/"+api.ReservedPrefix+"/"+string(candidate)+"/"); ok {
			route, tail = candidate, rest
			break
		}
	}
	if route == "" || strings.ContainsAny(tail, "?#\\") {
		return "", "", ErrPreviewPath
	}
	segments := strings.Split(tail, "/")
	for i, segment := range segments {
		decoded, err := url.PathUnescape(segment)
		if err != nil || strings.ContainsAny(decoded, "/\\") {
			return "", "", ErrPreviewPath
		}
		segments[i] = decoded
	}
	decoded := strings.Join(segments, "/")
	if _, err := BuildPreviewPath(route, decoded); err != nil {
		return "", "", err
	}
	return route, decoded, nil
}

func validatePreviewArtifactPath(p string) error {
	if len(p) > maxPreviewArtifactPathBytes || !utf8.ValidString(p) || strings.HasPrefix(p, "/") || strings.ContainsRune(p, '\\') {
		return ErrPreviewPath
	}
	if p == "" {
		return nil
	}
	for _, r := range p {
		if unicode.IsControl(r) || r == 0x2028 || r == 0x2029 {
			return ErrPreviewPath
		}
	}
	for i := 0; i+2 < len(p); i++ {
		if p[i] == '%' && isHex(p[i+1]) && isHex(p[i+2]) {
			return ErrPreviewPath
		}
	}
	for i, segment := range strings.Split(strings.TrimSuffix(p, "/"), "/") {
		if segment == "" || segment == "." || segment == ".." || (i == 0 && segment == api.ReservedPrefix) {
			return ErrPreviewPath
		}
	}
	return nil
}

func isHex(c byte) bool {
	return c >= '0' && c <= '9' || c >= 'a' && c <= 'f' || c >= 'A' && c <= 'F'
}
