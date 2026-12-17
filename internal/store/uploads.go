package store

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/mrRedSun/redrop/internal/ids"
)

// ErrQuota is returned when a write would exceed a quota.
var ErrQuota = errors.New("quota exceeded")

// checkQuota verifies the user quota and the server total inside tx for a
// pending change. User usage counts each open upload once, as the larger of
// its staged and unpacked bytes, because both hold the same content; userBytes
// replaces the usage of the upload named by replacing ("" for none). The
// server total counts staged and unpacked bytes separately, because both are
// on disk until the staged file is removed, and grows by totalAdd.
func checkQuota(ctx context.Context, tx *sql.Tx, userID, replacing string, userBytes, totalAdd, maxTotal int64) error {
	var used, quota, total int64
	if err := tx.QueryRowContext(ctx, `SELECT quota_bytes FROM users WHERE id = ?`, userID).Scan(&quota); err != nil {
		return err
	}
	if err := tx.QueryRowContext(ctx, `SELECT (SELECT coalesce(sum(v.size),0) FROM versions v JOIN artifacts a ON a.id = v.artifact_id WHERE a.user_id = ?) + (SELECT coalesce(sum(max(size, materialized)),0) FROM uploads WHERE user_id = ? AND id != ?)`, userID, userID, replacing).Scan(&used); err != nil {
		return err
	}
	if quota > 0 && used+userBytes > quota {
		return ErrQuota
	}
	if err := tx.QueryRowContext(ctx, `SELECT (SELECT coalesce(sum(size),0) FROM versions) + (SELECT coalesce(sum(size + materialized),0) FROM uploads)`).Scan(&total); err != nil {
		return err
	}
	if maxTotal > 0 && total+totalAdd > maxTotal {
		return ErrQuota
	}
	return nil
}

type Upload struct {
	ID           string
	UserID       string
	Size         int64
	Received     int64
	Materialized int64 // private in-flight or failed-cleanup reservation
	ExpiresAt    time.Time
	UploadTarget
}

// UploadTarget is what an upload was declared for when it started.
type UploadTarget struct {
	ArtifactID string // the artifact it is a new version of; "" when undeclared
	E2E        bool   // end-to-end encrypted content
}

var ErrUploadLimit = errors.New("too many open uploads")

func (s *UploadRepo) CreateUpload(ctx context.Context, userID string, size int64, target UploadTarget, ttl time.Duration, maxTotal int64, maxOpen int) (*Upload, error) {
	n := now()
	u := &Upload{ID: ids.Random(16), UserID: userID, Size: size, ExpiresAt: ts(n + int64(ttl/time.Second)), UploadTarget: target}
	err := s.Tx(ctx, func(tx *sql.Tx) error {
		var count int
		if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM uploads WHERE user_id = ?`, userID).Scan(&count); err != nil {
			return err
		}
		if count >= maxOpen {
			return ErrUploadLimit
		}
		if err := checkQuota(ctx, tx, userID, "", size, size, maxTotal); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO uploads (id, user_id, size, created_at, expires_at, artifact_id, e2e) VALUES (?,?,?,?,?,?,?)`, u.ID, userID, size, n, u.ExpiresAt.Unix(), target.ArtifactID, target.E2E)
		return err
	})
	return u, err
}

// ReserveMaterialization reserves each file's declared unpacked size before any
// blob bytes are written. Upload bytes remain reserved until safely removed.
func (s *UploadRepo) ReserveMaterialization(ctx context.Context, userID, id string, size, maxTotal int64) error {
	return s.Tx(ctx, func(tx *sql.Tx) error {
		var usage int64 // the upload's user usage after this reservation
		if err := tx.QueryRowContext(ctx, `SELECT max(size, materialized + ?) FROM uploads WHERE id = ? AND user_id = ? AND expires_at > ?`, size, id, userID, now()).Scan(&usage); err != nil {
			return notFound(err)
		}
		if err := checkQuota(ctx, tx, userID, id, usage, size, maxTotal); err != nil {
			return err
		}
		res, err := tx.ExecContext(ctx, `UPDATE uploads SET materialized = materialized + ? WHERE id = ? AND user_id = ? AND expires_at > ?`, size, id, userID, now())
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return ErrNotFound
		}
		return nil
	})
}

func finishMaterialization(ctx context.Context, tx *sql.Tx, userID, id string) error {
	if id == "" { // store callers without a filesystem upload
		return nil
	}
	res, err := tx.ExecContext(ctx, `UPDATE uploads SET materialized = 0 WHERE id = ? AND user_id = ? AND expires_at > ?`, id, userID, now())
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return ErrNotFound
	}
	return nil
}

// ResetMaterialization is called only after a failed attempt's blobs are removed.
func (s *UploadRepo) ResetMaterialization(ctx context.Context, userID, id string) error {
	_, err := s.DB.ExecContext(ctx, `UPDATE uploads SET materialized = 0 WHERE id = ? AND user_id = ?`, id, userID)
	return err
}

func (s *UploadRepo) UploadByID(ctx context.Context, userID, id string) (*Upload, error) {
	var u Upload
	var exp int64
	err := s.DB.QueryRowContext(ctx, `SELECT id, user_id, size, received, materialized, expires_at, artifact_id, e2e FROM uploads WHERE id = ? AND user_id = ? AND expires_at > ?`, id, userID, now()).
		Scan(&u.ID, &u.UserID, &u.Size, &u.Received, &u.Materialized, &exp, &u.ArtifactID, &u.E2E)
	if err != nil {
		return nil, notFound(err)
	}
	u.ExpiresAt = ts(exp)
	return &u, nil
}

func (s *UploadRepo) SetUploadReceived(ctx context.Context, id string, received int64, idle time.Duration) error {
	_, err := s.DB.ExecContext(ctx, `UPDATE uploads SET received = ?, expires_at = CASE WHEN ? > received THEN ? ELSE expires_at END WHERE id = ?`, received, received, time.Now().Add(idle).Unix(), id)
	return err
}

func (s *UploadRepo) DeleteUpload(ctx context.Context, id string) error {
	_, err := s.DB.ExecContext(ctx, `DELETE FROM uploads WHERE id = ?`, id)
	return err
}

// ExpiredUpload is an upload past its idle expiry. Materialized is nonzero
// when a crashed or failed rollback may have left unpacked blobs behind.
type ExpiredUpload struct {
	ID           string
	Materialized int64
}

// ExpiredUploads lists uploads whose idle expiry has passed.
func (s *UploadRepo) ExpiredUploads(ctx context.Context) ([]ExpiredUpload, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT id, materialized FROM uploads WHERE expires_at <= ?`, now())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ExpiredUpload
	for rows.Next() {
		var u ExpiredUpload
		if err := rows.Scan(&u.ID, &u.Materialized); err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

// UploadExpired rechecks expiry after the service claims an idle upload, and
// returns its unpacked-byte reservation. A chunk may have renewed it since the
// maintenance candidate list was read.
func (s *UploadRepo) UploadExpired(ctx context.Context, id string) (expired bool, materialized int64, err error) {
	err = s.DB.QueryRowContext(ctx, `SELECT expires_at <= ?, materialized FROM uploads WHERE id = ?`, now(), id).Scan(&expired, &materialized)
	if errors.Is(err, sql.ErrNoRows) {
		return false, 0, nil
	}
	return expired, materialized, err
}

// UploadExists reports whether the upload still exists. A failed read
// reports true: callers delete what does not exist, never on a guess.
func (s *UploadRepo) UploadExists(ctx context.Context, id string) bool {
	var n int
	if err := s.DB.QueryRowContext(ctx, `SELECT count(*) FROM uploads WHERE id = ?`, id).Scan(&n); err != nil {
		return true
	}
	return n > 0
}
