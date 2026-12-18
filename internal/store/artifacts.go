package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/mrRedSun/redrop/internal/domain"
	"github.com/mrRedSun/redrop/internal/ids"
)

type Artifact struct {
	ID             string
	Slug           string
	UserID         string
	OwnerUsername  string
	TokenID        string
	TokenName      string
	Title          string
	CurrentVersion int
	PasswordHash   string
	MaxViews       int
	Views          int
	Previews       int
	AccessGen      int
	Revoked        bool // by the owner
	AdminRevoked   bool // by an administrator; only an administrator clears it
	CreatedAt      time.Time
	UpdatedAt      time.Time
	ExpiresAt      *time.Time
	ExhaustedAt    *time.Time
	LastViewedAt   *time.Time
	InfoButton     *bool  // nil = server default
	OldVersions    bool   // viewers may open older versions
	Feedback       bool   // viewers may leave comments
	BrowseFiles    bool   // viewers may browse the files of a bundle with an entry page
	LastVersion    int    // highest version number ever used
	E2E            bool   // end-to-end encrypted: every version is ciphertext
	E2EKeyCheck    string // the key check every version must match ("" when plaintext)
	// Class is artifacts.kind (domain.Class*): plain, e2e, review or tunnel.
	Class string

	// Current version details (joined). A tunnel without a version row
	// reads as kind tunnel, published when it was created.
	Kind      string
	Published time.Time // when the current version was published
	Size      int64
	Files     int
	Entry     string
	SPA       bool
	TotalSize int64 // all retained versions; zero from ArtifactForServing
	Versions  int   // retained versions; zero from ArtifactForServing
	// CurrentE2E: the current version is end-to-end encrypted.
	CurrentE2E bool
}

// Status computes the lifecycle state at time t.
func (a *Artifact) Status(t time.Time) string {
	switch {
	case a.Revoked || a.AdminRevoked:
		return domain.StatusRevoked
	case a.ExpiresAt != nil && !t.Before(*a.ExpiresAt):
		return domain.StatusExpired
	case a.MaxViews > 0 && a.Views >= a.MaxViews:
		return domain.StatusExhausted
	}
	return domain.StatusActive
}

type File struct {
	Path        string
	Blob        string
	Size        int64
	ContentType string
}

type NewVersion struct {
	UploadID  string // reservation converted to committed bytes in the same transaction
	Kind      string
	Entry     string
	SPA       bool
	Note      string
	TokenName string
	Files     []File
	E2E       bool // end-to-end encrypted
	// Expect is the number the version must get, or 0 for the next one.
	// End-to-end encrypted content is bound to its number, so it can't take
	// another (ErrVersionTaken).
	Expect int
	// Review guards a new version of a review artifact (Kind review only).
	Review *ReviewPublish
}

func (v *NewVersion) size() int64 {
	var n int64
	for _, f := range v.Files {
		n += f.Size
	}
	return n
}

// artifactColumns are an artifact's own columns and its current version's.
const artifactColumns = `SELECT a.id, a.slug, a.user_id, u.username, coalesce(a.token_id,''), a.token_name, a.title, a.current_version, a.password_hash,
	a.max_views, a.views, a.previews, a.access_gen, a.revoked, a.admin_revoked, a.created_at, a.updated_at, a.expires_at, a.exhausted_at, a.last_viewed_at, a.info_button, a.viewer_old_versions, a.feedback, a.browse_files, a.last_version,
	a.e2e, a.e2e_key_check, a.kind,
	coalesce(v.kind,''), coalesce(v.size,0), coalesce(v.files,0), coalesce(v.entry,''), coalesce(v.spa,0), coalesce(v.created_at,0), coalesce(v.e2e,0)`

// artifactAggregates are the owner-facing totals over every retained
// version: two correlated subqueries per row.
const artifactAggregates = `,
	(SELECT coalesce(sum(size),0) FROM versions WHERE artifact_id = a.id),
	(SELECT count(*) FROM versions WHERE artifact_id = a.id)`

const artifactFrom = `
	FROM artifacts a JOIN users u ON u.id = a.user_id
	LEFT JOIN versions v ON v.artifact_id = a.id AND v.number = a.current_version`

// artifactSelect reads full artifacts, totals included, for owners,
// administrators and the CLI.
const artifactSelect = artifactColumns + artifactAggregates + artifactFrom

// servingSelect reads what serving a link needs: everything but the totals.
const servingSelect = artifactColumns + artifactFrom

func scanArtifact(r scanner) (*Artifact, error) { return scanArtifactRow(r, true) }

// scanArtifactRow scans a row of artifactSelect, or of servingSelect when
// aggregates is false (TotalSize and Versions stay zero).
func scanArtifactRow(r scanner, aggregates bool) (*Artifact, error) {
	var a Artifact
	var created, updated int64
	var published int64
	var exp, exh, last sql.NullInt64
	var info sql.NullBool
	dest := []any{&a.ID, &a.Slug, &a.UserID, &a.OwnerUsername, &a.TokenID, &a.TokenName, &a.Title, &a.CurrentVersion, &a.PasswordHash,
		&a.MaxViews, &a.Views, &a.Previews, &a.AccessGen, &a.Revoked, &a.AdminRevoked, &created, &updated, &exp, &exh, &last, &info, &a.OldVersions, &a.Feedback, &a.BrowseFiles, &a.LastVersion,
		&a.E2E, &a.E2EKeyCheck, &a.Class,
		&a.Kind, &a.Size, &a.Files, &a.Entry, &a.SPA, &published, &a.CurrentE2E}
	if aggregates {
		dest = append(dest, &a.TotalSize, &a.Versions)
	}
	if err := r.Scan(dest...); err != nil {
		return nil, notFound(err)
	}
	if info.Valid {
		a.InfoButton = &info.Bool
	}
	a.CreatedAt, a.UpdatedAt, a.Published = ts(created), ts(updated), ts(published)
	if a.Class == domain.ClassTunnel && a.Kind == "" {
		// Tunnels created at schema 13 or later have no version row.
		a.Kind, a.Published = domain.KindTunnel, a.CreatedAt
	}
	a.ExpiresAt, a.ExhaustedAt, a.LastViewedAt = tsp(exp), tsp(exh), tsp(last)
	return &a, nil
}

func (s *ArtifactRepo) ArtifactByID(ctx context.Context, id string) (*Artifact, error) {
	return scanArtifact(s.DB.QueryRowContext(ctx, artifactSelect+` WHERE a.id = ?`, id))
}

func (s *ArtifactRepo) ArtifactBySlug(ctx context.Context, slug string) (*Artifact, error) {
	return scanArtifact(s.DB.QueryRowContext(ctx, artifactSelect+` WHERE a.slug = ?`, slug))
}

// ArtifactForServing is ArtifactBySlug for the content path, which runs on
// every request to an artifact host: every field access decisions and
// serving read, without the totals over all retained versions (TotalSize
// and Versions are zero). Owner, administrator and CLI views use
// ArtifactBySlug or ArtifactByID.
func (s *ArtifactRepo) ArtifactForServing(ctx context.Context, slug string) (*Artifact, error) {
	return scanArtifactRow(s.DB.QueryRowContext(ctx, servingSelect+` WHERE a.slug = ?`, slug), false)
}

type ListFilter struct {
	UserID string // empty = all users
	Query  string
	Limit  int
}

func (s *ArtifactRepo) ListArtifacts(ctx context.Context, f ListFilter) ([]*Artifact, error) {
	q := artifactSelect + ` WHERE 1=1`
	var args []any
	if f.UserID != "" {
		q += ` AND a.user_id = ?`
		args = append(args, f.UserID)
	}
	if f.Query != "" {
		q += ` AND (a.title LIKE ? ESCAPE '\' OR a.id = ? OR a.token_name LIKE ? ESCAPE '\')`
		like := "%" + strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(f.Query) + "%"
		args = append(args, like, f.Query, like)
	}
	q += ` ORDER BY a.updated_at DESC`
	if f.Limit > 0 {
		q += ` LIMIT ?`
		args = append(args, f.Limit)
	}
	rows, err := s.DB.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*Artifact
	for rows.Next() {
		a, err := scanArtifact(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

func insertVersion(ctx context.Context, tx *sql.Tx, artifactID string, number int, v *NewVersion) error {
	if _, err := tx.ExecContext(ctx, `INSERT INTO versions (artifact_id, number, kind, size, files, entry, spa, note, note_public, token_name, created_at, e2e) VALUES (?,?,?,?,?,?,?,?,1,?,?,?)`,
		artifactID, number, v.Kind, v.size(), len(v.Files), v.Entry, v.SPA, v.Note, v.TokenName, now(), v.E2E); err != nil {
		return err
	}
	stmt, err := tx.PrepareContext(ctx, `INSERT INTO files (artifact_id, version, path, blob, size, content_type) VALUES (?,?,?,?,?,?)`)
	if err != nil {
		return err
	}
	defer stmt.Close()
	for _, f := range v.Files {
		if _, err := stmt.ExecContext(ctx, artifactID, number, f.Path, f.Blob, f.Size, f.ContentType); err != nil {
			return err
		}
	}
	return nil
}

type NewArtifact struct {
	// ID is a reserved artifact ID (end-to-end encrypted content is bound to
	// it), or "" to mint one.
	ID           string
	UserID       string
	TokenID      string
	TokenName    string
	Title        string
	PasswordHash string
	MaxViews     int
	ExpiresAt    *time.Time
	InfoButton   *bool // nil = server default
	OldVersions  bool
	Feedback     bool
	BrowseFiles  bool
	E2E          bool   // end-to-end encrypted
	E2EKeyCheck  string // required with E2E
}

// classOf is the class a new artifact's first version gives it.
func classOf(na *NewArtifact, v *NewVersion) string {
	switch {
	case v.Kind == domain.KindReview:
		return domain.ClassReview
	case na.E2E:
		return domain.ClassE2E
	}
	return domain.ClassPlain
}

// ErrIDTaken means a reserved artifact ID is already in use.
var ErrIDTaken = errors.New("artifact ID already in use")

// ErrVersionTaken means a version could not get the number it expected.
var ErrVersionTaken = errors.New("version number already taken")

func (s *ArtifactRepo) CreateArtifact(ctx context.Context, na *NewArtifact, v *NewVersion, maxTotal int64) (string, error) {
	id := na.ID
	if id == "" {
		id = ids.ID()
	}
	if v.Expect > 1 {
		return "", ErrVersionTaken
	}
	err := s.Tx(ctx, func(tx *sql.Tx) error {
		if err := finishMaterialization(ctx, tx, na.UserID, v.UploadID); err != nil {
			return err
		}
		if err := checkQuota(ctx, tx, na.UserID, v.UploadID, v.size(), v.size(), maxTotal); err != nil {
			return err
		}
		var tok sql.NullString
		if na.TokenID != "" {
			tok = sql.NullString{String: na.TokenID, Valid: true}
		}
		n := now()
		if err := s.withNewSlug(func(slug string) error {
			// An owner suspended while this publication ran gets an artifact
			// revoked from the start (DESIGN.md "Abuse handling").
			_, err := tx.ExecContext(ctx, `INSERT INTO artifacts (id, slug, user_id, token_id, token_name, title, current_version, password_hash, max_views, created_at, updated_at, expires_at, info_button, viewer_old_versions, feedback, browse_files, last_version, e2e, e2e_key_check, kind, admin_revoked)
			VALUES (?,?,?,?,?,?,1,?,?,?,?,?,?,?,?,?,1,?,?,?,(SELECT disabled FROM users WHERE id = ?))`, id, slug, na.UserID, tok, na.TokenName, na.Title, na.PasswordHash, na.MaxViews, n, n, nullTime(na.ExpiresAt), nullBool(na.InfoButton), na.OldVersions, na.Feedback, na.BrowseFiles, na.E2E, na.E2EKeyCheck, classOf(na, v), na.UserID)
			return err
		}); err != nil {
			if strings.Contains(err.Error(), "UNIQUE constraint failed: artifacts.id") {
				return ErrIDTaken
			}
			return err
		}
		if err := insertVersion(ctx, tx, id, 1, v); err != nil {
			return err
		}
		if v.Kind == domain.KindReview {
			return insertReviewRound(ctx, tx, id, 1)
		}
		return nil
	})
	return id, err
}

// AddVersion appends a version and makes it current. keep > 0 prunes older versions.
func (s *ArtifactRepo) AddVersion(ctx context.Context, artifactID, userID string, v *NewVersion, maxTotal int64, keep int) (int, error) {
	var number int
	err := s.Tx(ctx, func(tx *sql.Tx) error {
		if err := finishMaterialization(ctx, tx, userID, v.UploadID); err != nil {
			return err
		}
		if err := checkQuota(ctx, tx, userID, v.UploadID, v.size(), v.size(), maxTotal); err != nil {
			return err
		}
		// Never reuse a number, even one whose version was deleted.
		if err := tx.QueryRowContext(ctx, `SELECT max(last_version, coalesce((SELECT max(number) FROM versions WHERE artifact_id = ?), 0)) + 1 FROM artifacts WHERE id = ?`, artifactID, artifactID).Scan(&number); err != nil {
			return notFound(err)
		}
		if v.Expect != 0 && v.Expect != number {
			return ErrVersionTaken
		}
		if err := checkReviewClass(ctx, tx, artifactID, v.Kind); err != nil {
			return err
		}
		if v.Kind == domain.KindReview {
			if err := prepareReviewVersion(ctx, tx, artifactID, v.Review); err != nil {
				return err
			}
		}
		if err := insertVersion(ctx, tx, artifactID, number, v); err != nil {
			return err
		}
		if v.Kind == domain.KindReview {
			if err := insertReviewRound(ctx, tx, artifactID, number); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, `UPDATE artifacts SET current_version = ?, last_version = ?, updated_at = ? WHERE id = ?`, number, number, now(), artifactID); err != nil {
			return err
		}
		if keep > 0 {
			if _, err := tx.ExecContext(ctx, `DELETE FROM versions WHERE artifact_id = ? AND number <= ?`, artifactID, number-keep); err != nil {
				return err
			}
		}
		return nil
	})
	return number, err
}

// SetCurrentVersion makes a retained version current. It refuses to leave
// an open review round (ErrReviewOpen): only a new version replaces one.
func (s *ArtifactRepo) SetCurrentVersion(ctx context.Context, artifactID string, number int) error {
	return s.Tx(ctx, func(tx *sql.Tx) error {
		var current int
		var exists bool
		if err := tx.QueryRowContext(ctx, `SELECT current_version, EXISTS (SELECT 1 FROM versions WHERE artifact_id = ? AND number = ?) FROM artifacts WHERE id = ?`,
			artifactID, number, artifactID).Scan(&current, &exists); err != nil {
			return notFound(err)
		}
		switch {
		case !exists:
			return ErrNotFound
		case number == current:
			return nil
		}
		if err := checkRollback(ctx, tx, artifactID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `UPDATE artifacts SET current_version = ?, updated_at = ? WHERE id = ?`, number, now(), artifactID)
		return err
	})
}

// ArtifactUpdate applies non-nil fields.
type ArtifactUpdate struct {
	Title        *string
	ExpiresAt    **time.Time
	PasswordHash *string
	MaxViews     *int
	ResetViews   bool
	Revoked      *bool
	AdminRevoked *bool
	RotateSlug   bool
	BumpGen      bool
	SPA          *bool
	InfoButton   *bool
	OldVersions  *bool
	Feedback     *bool
	BrowseFiles  *bool
}

func (s *ArtifactRepo) UpdateArtifact(ctx context.Context, id string, u ArtifactUpdate) error {
	return s.Tx(ctx, func(tx *sql.Tx) error {
		set := []string{"updated_at = ?"}
		args := []any{now()}
		if u.Title != nil {
			set, args = append(set, "title = ?"), append(args, *u.Title)
		}
		if u.ExpiresAt != nil {
			set, args = append(set, "expires_at = ?"), append(args, nullTime(*u.ExpiresAt))
		}
		if u.PasswordHash != nil {
			set, args = append(set, "password_hash = ?"), append(args, *u.PasswordHash)
		}
		if u.MaxViews != nil {
			set, args = append(set, "max_views = ?"), append(args, *u.MaxViews)
		}
		if u.ResetViews {
			set = append(set, "views = 0")
		}
		if u.MaxViews != nil || u.ResetViews {
			// Re-evaluate exhaustion after limits change.
			set = append(set, "exhausted_at = NULL")
		}
		if u.Revoked != nil {
			set, args = append(set, "revoked = ?"), append(args, *u.Revoked)
		}
		if u.AdminRevoked != nil {
			set, args = append(set, "admin_revoked = ?"), append(args, *u.AdminRevoked)
		}
		if u.InfoButton != nil {
			set, args = append(set, "info_button = ?"), append(args, *u.InfoButton)
		}
		if u.OldVersions != nil {
			set, args = append(set, "viewer_old_versions = ?"), append(args, *u.OldVersions)
		}
		if u.Feedback != nil {
			set, args = append(set, "feedback = ?"), append(args, *u.Feedback)
		}
		if u.BrowseFiles != nil {
			set, args = append(set, "browse_files = ?"), append(args, *u.BrowseFiles)
		}
		slugArg := -1
		if u.RotateSlug {
			set, args, slugArg = append(set, "slug = ?"), append(args, ""), len(args)
		}
		if u.BumpGen || u.RotateSlug || u.PasswordHash != nil || (u.Revoked != nil && *u.Revoked) || (u.AdminRevoked != nil && *u.AdminRevoked) {
			set = append(set, "access_gen = access_gen + 1")
		}
		args = append(args, id)
		var res sql.Result
		update := func() (err error) {
			res, err = tx.ExecContext(ctx, `UPDATE artifacts SET `+strings.Join(set, ", ")+` WHERE id = ?`, args...)
			return err
		}
		var err error
		if slugArg >= 0 {
			err = s.withNewSlug(func(slug string) error { args[slugArg] = slug; return update() })
		} else {
			err = update()
		}
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return ErrNotFound
		}
		if u.SPA != nil {
			if _, err := tx.ExecContext(ctx, `UPDATE versions SET spa = ? WHERE artifact_id = ? AND number = (SELECT current_version FROM artifacts WHERE id = ?)`, *u.SPA, id, id); err != nil {
				return err
			}
		}
		// Mark exhausted immediately if new limit already reached.
		_, err = tx.ExecContext(ctx, `UPDATE artifacts SET exhausted_at = ? WHERE id = ? AND max_views > 0 AND views >= max_views AND exhausted_at IS NULL`, now(), id)
		return err
	})
}

func (s *ArtifactRepo) DeleteArtifact(ctx context.Context, id string) error {
	res, err := s.DB.ExecContext(ctx, `DELETE FROM artifacts WHERE id = ?`, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

type VersionRow struct {
	Number     int
	Kind       string
	Size       int64
	Files      int
	Entry      string
	SPA        bool
	Note       string
	NotePublic bool // shown to viewers; false for notes written before they could be
	TokenName  string
	CreatedAt  time.Time
	E2E        bool // end-to-end encrypted
}

// VersionAt returns one version's row, or ErrNotFound when it is not retained.
func (s *ArtifactRepo) VersionAt(ctx context.Context, artifactID string, number int) (VersionRow, error) {
	var v VersionRow
	var created int64
	err := s.DB.QueryRowContext(ctx, `SELECT number, kind, size, files, entry, spa, note, note_public, token_name, created_at, e2e FROM versions WHERE artifact_id = ? AND number = ?`, artifactID, number).
		Scan(&v.Number, &v.Kind, &v.Size, &v.Files, &v.Entry, &v.SPA, &v.Note, &v.NotePublic, &v.TokenName, &created, &v.E2E)
	if err != nil {
		return VersionRow{}, notFound(err)
	}
	v.CreatedAt = ts(created)
	return v, nil
}

func (s *ArtifactRepo) ListVersions(ctx context.Context, artifactID string) ([]VersionRow, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT number, kind, size, files, entry, spa, note, note_public, token_name, created_at, e2e FROM versions WHERE artifact_id = ? ORDER BY number DESC`, artifactID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []VersionRow
	for rows.Next() {
		var v VersionRow
		var created int64
		if err := rows.Scan(&v.Number, &v.Kind, &v.Size, &v.Files, &v.Entry, &v.SPA, &v.Note, &v.NotePublic, &v.TokenName, &created, &v.E2E); err != nil {
			return nil, err
		}
		v.CreatedAt = ts(created)
		out = append(out, v)
	}
	return out, rows.Err()
}

func (s *ArtifactRepo) DeleteVersion(ctx context.Context, artifactID string, number int) error {
	res, err := s.DB.ExecContext(ctx, `DELETE FROM versions WHERE artifact_id = ? AND number = ? AND number != (SELECT current_version FROM artifacts WHERE id = ?)`, artifactID, number, artifactID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *ArtifactRepo) ListFiles(ctx context.Context, artifactID string, version int) ([]File, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT path, blob, size, content_type FROM files WHERE artifact_id = ? AND version = ? ORDER BY path`, artifactID, version)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []File
	for rows.Next() {
		var f File
		if err := rows.Scan(&f.Path, &f.Blob, &f.Size, &f.ContentType); err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

func (s *ArtifactRepo) FileAt(ctx context.Context, artifactID string, version int, path string) (*File, error) {
	var f File
	err := s.DB.QueryRowContext(ctx, `SELECT path, blob, size, content_type FROM files WHERE artifact_id = ? AND version = ? AND path = ?`, artifactID, version, path).
		Scan(&f.Path, &f.Blob, &f.Size, &f.ContentType)
	if err != nil {
		return nil, notFound(err)
	}
	return &f, nil
}

// HasDir reports whether any file of the version lives under dir, which
// ends in "/". The match is exact and case-sensitive, like the paths.
func (s *ArtifactRepo) HasDir(ctx context.Context, artifactID string, version int, dir string) (bool, error) {
	var ok bool
	err := s.DB.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM files WHERE artifact_id = ? AND version = ? AND path >= ? AND path < ?)`,
		artifactID, version, dir, directoryUpperBound(dir)).Scan(&ok)
	return ok, err
}

// PurgeArtifacts deletes artifacts whose content retention has ended and
// returns the IDs it removed, so callers can tell live state about them as
// they do after an explicit delete. The delete commits only once every ID is
// read: an artifact is never removed without being reported.
func (s *ArtifactRepo) PurgeArtifacts(ctx context.Context, expiredRetention, exhaustedWindow time.Duration) ([]string, error) {
	n := now()
	var ids []string
	err := s.Tx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `DELETE FROM artifacts WHERE
			(expires_at IS NOT NULL AND expires_at + ? <= ?) OR
			(exhausted_at IS NOT NULL AND max_views > 0 AND views >= max_views AND exhausted_at + ? <= ?)
			RETURNING id`,
			int64(expiredRetention.Seconds()), n, int64(exhaustedWindow.Seconds()), n)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				return err
			}
			ids = append(ids, id)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	return ids, nil
}

// ReferencedBlobs returns the set of blob hashes still referenced.
func (s *ArtifactRepo) ReferencedBlobs(ctx context.Context) (map[string]struct{}, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT DISTINCT blob FROM files`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]struct{}{}
	for rows.Next() {
		var b string
		if err := rows.Scan(&b); err != nil {
			return nil, err
		}
		out[b] = struct{}{}
	}
	return out, rows.Err()
}

// referenceBatch stays well below SQLite's bound-variable limit.
const referenceBatch = 500

// ReferencedBlobsAmong returns which of hashes some file still references.
// Publication rollback uses it to look up only the blobs it created.
func (s *ArtifactRepo) ReferencedBlobsAmong(ctx context.Context, hashes []string) (map[string]struct{}, error) {
	out := map[string]struct{}{}
	for start := 0; start < len(hashes); start += referenceBatch {
		batch := hashes[start:min(start+referenceBatch, len(hashes))]
		args := make([]any, len(batch))
		for i, h := range batch {
			args[i] = h
		}
		rows, err := s.DB.QueryContext(ctx, `SELECT DISTINCT blob FROM files WHERE blob IN (?`+strings.Repeat(",?", len(batch)-1)+`)`, args...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var b string
			if err := rows.Scan(&b); err != nil {
				rows.Close()
				return nil, err
			}
			out[b] = struct{}{}
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return nil, err
		}
	}
	return out, nil
}

// slugAttempts bounds retries when a freshly minted slug is already taken.
// With ~2^51.7 slugs a single collision is already improbable.
const slugAttempts = 5

// ErrSlugExhausted means every attempt to mint a unique slug collided.
var ErrSlugExhausted = errors.New("could not mint a unique artifact slug")

// withNewSlug runs exec with fresh slugs until it does not violate the slug
// uniqueness constraint. SQLite rolls back only the failed statement, so the
// surrounding transaction stays usable between attempts.
func (s *conn) withNewSlug(exec func(slug string) error) error {
	for range slugAttempts {
		err := exec(s.newSlug())
		if err == nil || !isSlugConflict(err) {
			return err
		}
	}
	return ErrSlugExhausted
}

func isSlugConflict(err error) bool {
	return strings.Contains(err.Error(), "UNIQUE constraint failed: artifacts.slug")
}
