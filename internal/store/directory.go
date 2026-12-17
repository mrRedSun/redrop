package store

import (
	"context"
	"errors"
	"fmt"
	"strings"
)

// DirectoryEntry is an immediate child, synthesized from stored file paths.
// Directory sizes are zero, not a recursive aggregate.
type DirectoryEntry struct {
	Name  string
	IsDir bool
	Size  int64
}

// directoryPageSQL derives immediate children of one directory. %RANGE% is
// replaced by directoryRange for a non-root directory. ?1 artifact, ?2
// version, ?3 directory prefix, ?4 whether a cursor is set, ?5/?6 the cursor's
// kind and name, ?7 the limit, ?8 the exclusive upper path bound.
const directoryPageSQL = `
	WITH descendants AS (
		SELECT substr(path, length(?3) + 1) AS rest, size
		FROM files
		WHERE artifact_id = ?1 AND version = ?2 %RANGE% AND length(path) > length(?3)
	), children AS (
		SELECT CASE WHEN instr(rest, '/') > 0 THEN substr(rest, 1, instr(rest, '/') - 1) ELSE rest END AS name,
		       (instr(rest, '/') > 0) AS is_dir,
		       CASE WHEN instr(rest, '/') > 0 THEN 0 ELSE size END AS size
		FROM descendants
	), unique_children AS (
		SELECT name, is_dir, max(size) AS size FROM children GROUP BY name, is_dir
	)
	SELECT name, is_dir, size FROM unique_children
	WHERE NOT ?4 OR is_dir < ?5 OR (is_dir = ?5 AND name COLLATE BINARY > ?6)
	ORDER BY is_dir DESC, name COLLATE BINARY ASC LIMIT ?7`

// directoryRange seeks the (artifact_id, version, path) primary key to the
// directory's paths instead of testing every path in the snapshot. dir is ?3
// of the query, and its exclusive upper bound is the parameter numbered upper:
// the clause and that bound, or none for the root.
func directoryRange(dir string, upper int) (clause string, bound []any) {
	if dir == "" {
		return "", nil
	}
	return fmt.Sprintf("AND path >= ?3 AND path < ?%d", upper), []any{directoryUpperBound(dir)}
}

// directoryUpperBound is the smallest string above every path under dir. dir
// ends in "/", and "0" is the next byte after it.
func directoryUpperBound(dir string) string {
	return dir[:len(dir)-1] + "0"
}

// directoryPageQuery binds directoryPageSQL, adding the primary-key range for a
// non-root directory.
func directoryPageQuery(artifactID string, version int, dir string, hasAfter, afterDir bool, afterName string, limit int) (string, []any) {
	rangeSQL, bound := directoryRange(dir, 8)
	args := append([]any{artifactID, version, dir, hasAfter, afterDir, afterName, limit}, bound...)
	return strings.Replace(directoryPageSQL, "%RANGE%", rangeSQL, 1), args
}

// DirectoryPage returns at most limit immediate children, directories first and
// then bytewise name order. after is an exclusive key, not an offset. The caller
// validates the artifact-relative directory (empty for root, else ending in /)
// and binds its cursor to an authorized immutable artifact/version/directory.
//
// Unlike DirFiles, no descendant limit can hide a later child. SQLite derives
// the child keys without returning or materializing a file tree in Go. The
// existing primary key bounds the scan to the directory's descendants; no schema
// change or new index is needed. limit includes the caller's optional one-row
// lookahead to decide whether to issue a next-page cursor.
func (s *ArtifactRepo) DirectoryPage(ctx context.Context, artifactID string, version int, dir string, after *DirectoryEntry, limit int) ([]DirectoryEntry, error) {
	if limit < 1 {
		return nil, errors.New("directory page limit must be positive")
	}
	hasAfter, afterDir, afterName := false, false, ""
	if after != nil {
		hasAfter, afterDir, afterName = true, after.IsDir, after.Name
	}
	query, args := directoryPageQuery(artifactID, version, dir, hasAfter, afterDir, afterName, limit)
	rows, err := s.DB.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []DirectoryEntry
	for rows.Next() {
		var entry DirectoryEntry
		if err := rows.Scan(&entry.Name, &entry.IsDir, &entry.Size); err != nil {
			return nil, err
		}
		out = append(out, entry)
	}
	return out, rows.Err()
}

// FileFold returns the bytewise-first file directly in dir whose name equals
// name ASCII case-insensitively (SQLite's lower() folds ASCII only, so the
// match is deterministic), or ErrNotFound. dir is "" or ends in "/", like
// DirectoryPage's, and name holds no "/".
func (s *ArtifactRepo) FileFold(ctx context.Context, artifactID string, version int, dir, name string) (*File, error) {
	query := `SELECT path, blob, size, content_type FROM files
		WHERE artifact_id = ?1 AND version = ?2 %RANGE% AND lower(substr(path, length(?3) + 1)) = lower(?4)
		ORDER BY path COLLATE BINARY LIMIT 1`
	rangeSQL, bound := directoryRange(dir, 5)
	args := append([]any{artifactID, version, dir, name}, bound...)
	var f File
	err := s.DB.QueryRowContext(ctx, strings.Replace(query, "%RANGE%", rangeSQL, 1), args...).Scan(&f.Path, &f.Blob, &f.Size, &f.ContentType)
	if err != nil {
		return nil, notFound(err)
	}
	return &f, nil
}

// ImagePaths returns at most limit paths of a version's files with an image
// content type, in bytewise path order.
func (s *ArtifactRepo) ImagePaths(ctx context.Context, artifactID string, version, limit int) ([]string, error) {
	if limit < 1 {
		return nil, errors.New("image path limit must be positive")
	}
	rows, err := s.DB.QueryContext(ctx, `SELECT path FROM files WHERE artifact_id = ? AND version = ? AND content_type LIKE 'image/%'
		ORDER BY path COLLATE BINARY LIMIT ?`, artifactID, version, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var p string
		if err := rows.Scan(&p); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}
