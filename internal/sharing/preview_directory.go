package sharing

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"unicode/utf8"

	"github.com/mrRedSun/redrop/internal/apperr"
	"github.com/mrRedSun/redrop/internal/store"
)

// ErrDirectoryCursor reports a malformed cursor, or one issued for another
// artifact, version or directory.
var ErrDirectoryCursor = errors.New("invalid directory cursor")

// maxDirectoryCursorBytes bounds cursor decoding. A key holds one path segment
// of at most maxPreviewArtifactPathBytes, which JSON may expand sixfold.
const maxDirectoryCursorBytes = 8 * maxPreviewArtifactPathBytes

// DirectoryPage is a nonrecursive listing. NextCursor is empty on the final
// page. Cursors are stable keys within the same immutable snapshot/directory;
// they are not access grants and contain no plaintext artifact identifier.
type DirectoryPage struct {
	Entries    []DirEntry
	NextCursor string
}

// directoryCursor is the exclusive key of the last entry on the previous page.
type directoryCursor struct {
	Scope string `json:"scope"`
	Name  string `json:"name"`
	IsDir bool   `json:"dir"`
}

// directoryScope binds a cursor to one snapshot and directory. JSON frames the
// components unambiguously, even for unusual stored names.
func directoryScope(snap Snapshot, dir string) string {
	key, _ := json.Marshal([]any{snap.ArtifactID, snap.Version, dir})
	hash := sha256.Sum256(key)
	return base64.RawURLEncoding.EncodeToString(hash[:])
}

// ListDirPage lists at most DirectoryEntries immediate children, directories
// first then bytewise by name, without the legacy ListDir descendant cutoff or
// swallowed storage errors. dir is decoded and artifact-relative, "" for root or
// ending in "/". Every call requires the transport's usual access and version
// checks. Encrypted snapshots have no server-known paths and are refused.
// Bundle entry and SPA policy do not affect browsing. A nonexistent/empty
// directory returns an empty page; the transport decides how to present its
// uniform miss. An entry whose name BuildPreviewPath rejects is still listed,
// so the transport links such an entry to raw content only.
func (s *Service) ListDirPage(ctx context.Context, snap Snapshot, dir, cursor string) (DirectoryPage, error) {
	if snap.E2E {
		return DirectoryPage{}, apperr.NotFound("not found")
	}
	if err := validatePreviewArtifactPath(dir); err != nil {
		return DirectoryPage{}, err
	}
	if dir != "" && !strings.HasSuffix(dir, "/") {
		return DirectoryPage{}, ErrPreviewPath
	}
	scope := directoryScope(snap, dir)
	after, err := decodeDirectoryCursor(scope, cursor)
	if err != nil {
		return DirectoryPage{}, err
	}
	pageSize := DefaultSharePreviewPolicy().DirectoryEntries
	// One lookahead row decides whether a next page exists.
	rows, err := s.db.DirectoryPage(ctx, snap.ArtifactID, snap.Version, dir, after, pageSize+1)
	if err != nil {
		return DirectoryPage{}, mapStore(err)
	}
	return newDirectoryPage(scope, rows, pageSize), nil
}

func newDirectoryPage(scope string, rows []store.DirectoryEntry, pageSize int) DirectoryPage {
	more := len(rows) > pageSize
	rows = rows[:min(len(rows), pageSize)]
	page := DirectoryPage{Entries: make([]DirEntry, 0, len(rows))}
	for _, row := range rows {
		page.Entries = append(page.Entries, DirEntry{Name: row.Name, IsDir: row.IsDir, Size: row.Size})
	}
	if more {
		last := rows[len(rows)-1]
		page.NextCursor = encodeDirectoryCursor(directoryCursor{Scope: scope, Name: last.Name, IsDir: last.IsDir})
	}
	return page
}

func encodeDirectoryCursor(key directoryCursor) string {
	b, _ := json.Marshal(key)
	return base64.RawURLEncoding.EncodeToString(b)
}

// decodeDirectoryCursor returns nil for the first page. It accepts only this
// package's canonical encoding, excluding duplicate fields, trailing JSON and
// alternate base64. Cursor contents grant nothing, so they are only checked for
// belonging to scope and for being a plausible stored name.
func decodeDirectoryCursor(scope, cursor string) (*store.DirectoryEntry, error) {
	if cursor == "" {
		return nil, nil
	}
	if len(cursor) > maxDirectoryCursorBytes {
		return nil, ErrDirectoryCursor
	}
	encoded, err := base64.RawURLEncoding.Strict().DecodeString(cursor)
	if err != nil {
		return nil, ErrDirectoryCursor
	}
	var key directoryCursor
	decoder := json.NewDecoder(bytes.NewReader(encoded))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&key); err != nil || key.Scope != scope || !validCursorName(key.Name) {
		return nil, ErrDirectoryCursor
	}
	if encodeDirectoryCursor(key) != cursor {
		return nil, ErrDirectoryCursor
	}
	return &store.DirectoryEntry{Name: key.Name, IsDir: key.IsDir}, nil
}

// validCursorName allows names BuildPreviewPath would refuse (for example a
// literal %41), so such a stored name never stops a cursor advancing.
func validCursorName(name string) bool {
	return name != "" && len(name) <= maxPreviewArtifactPathBytes && utf8.ValidString(name) &&
		!strings.ContainsAny(name, "/\\\x00")
}
