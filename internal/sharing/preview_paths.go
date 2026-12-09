package sharing

import (
	"errors"
	"net/url"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/mrRedSun/redrop/pkg/api"
)

// The rules for an artifact-relative path that redrop's own views (the code
// browser) may name: what a path may contain, and how it is escaped into and
// out of one URL path segment at a time. Where a transport puts such a path
// in its URLs is the transport's business (internal/content); this file knows
// no route. Raw artifact URLs and uploaded names are not changed by this
// policy.

var ErrPreviewPath = errors.New("invalid preview path")

// maxPathBytes is the longest artifact path a preview page names or links.
func maxPathBytes() int { return DefaultSharePreviewPolicy().PathBytes }

// ValidatePreviewPath checks a decoded artifact-relative path. "" is the root
// directory; other directories end in "/". A leading slash, dot or empty
// segments, backslashes, control characters, overlong paths and the reserved
// top-level namespace are rejected, never cleaned away. Encoding-looking names
// containing a literal %HH are rejected to avoid ambiguous second decoding.
// Other literal percent signs are supported.
func ValidatePreviewPath(p string) error {
	if len(p) > maxPathBytes() || !utf8.ValidString(p) || strings.HasPrefix(p, "/") || strings.ContainsRune(p, '\\') {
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

// EscapeArtifactPath escapes each segment of a decoded artifact-relative path
// for use in a URL path, keeping its slashes. It does not validate: callers
// that build a view URL check ValidatePreviewPath first; a stored file's raw
// URL is escaped as it is named.
func EscapeArtifactPath(p string) string {
	segments := strings.Split(p, "/")
	for i, segment := range segments {
		segments[i] = url.PathEscape(segment)
	}
	return strings.Join(segments, "/")
}

// UnescapeArtifactPath decodes an escaped URL path segment by segment, and
// validates the result (ValidatePreviewPath). It takes the escaped path, not
// URL.Path after decoding, and no query or fragment: HTTP adapters pass
// URL.EscapedPath() below their route prefix. A path is decoded exactly once.
// Encoded separators, malformed encodings and reserved-prefix escapes fail
// closed without path.Clean.
func UnescapeArtifactPath(escaped string) (string, error) {
	// At most three escaped bytes per decoded byte. Reject oversized input
	// before splitting or unescaping an untrusted request path.
	if len(escaped) > 3*maxPathBytes() || strings.ContainsAny(escaped, "?#\\") {
		return "", ErrPreviewPath
	}
	segments := strings.Split(escaped, "/")
	for i, segment := range segments {
		decoded, err := url.PathUnescape(segment)
		if err != nil || strings.ContainsAny(decoded, "/\\") {
			return "", ErrPreviewPath
		}
		segments[i] = decoded
	}
	decoded := strings.Join(segments, "/")
	if err := ValidatePreviewPath(decoded); err != nil {
		return "", err
	}
	return decoded, nil
}

func isHex(c byte) bool {
	return c >= '0' && c <= '9' || c >= 'a' && c <= 'f' || c >= 'A' && c <= 'F'
}
