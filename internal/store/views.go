package store

import (
	"context"
	"database/sql"
	"time"
)

const (
	OutcomeView        = "view"
	OutcomePreview     = "preview"
	OutcomeDenied      = "denied"
	OutcomeBadPassword = "bad_password"
)

// RecordView logs a visit outcome and, for views and link previews, updates
// the artifact's counters, all in one transaction.
func (s *ViewRepo) RecordView(ctx context.Context, artifactID, outcome, country, client string) error {
	return s.Tx(ctx, func(tx *sql.Tx) error {
		n := now()
		if _, err := tx.ExecContext(ctx, `INSERT INTO views (artifact_id, at, outcome, country, client) VALUES (?,?,?,?,?)`, artifactID, n, outcome, country, client); err != nil {
			return err
		}
		var err error
		switch outcome {
		case OutcomeView:
			_, err = tx.ExecContext(ctx, `UPDATE artifacts SET views = views + 1, last_viewed_at = ? WHERE id = ?`, n, artifactID)
		case OutcomePreview:
			_, err = tx.ExecContext(ctx, `UPDATE artifacts SET previews = previews + 1 WHERE id = ?`, artifactID)
		}
		return err
	})
}

// ConsumeView atomically counts a view on a view-limited artifact; it returns
// false when no views remain.
func (s *ViewRepo) ConsumeView(ctx context.Context, artifactID, country, client string) (bool, error) {
	ok := false
	err := s.Tx(ctx, func(tx *sql.Tx) error {
		n := now()
		res, err := tx.ExecContext(ctx, `UPDATE artifacts SET views = views + 1, last_viewed_at = ? WHERE id = ? AND (max_views = 0 OR views < max_views)`, n, artifactID)
		if err != nil {
			return err
		}
		if c, _ := res.RowsAffected(); c == 0 {
			return nil
		}
		ok = true
		if _, err := tx.ExecContext(ctx, `UPDATE artifacts SET exhausted_at = ? WHERE id = ? AND max_views > 0 AND views >= max_views AND exhausted_at IS NULL`, n, artifactID); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO views (artifact_id, at, outcome, country, client) VALUES (?,?,?,?,?)`, artifactID, n, OutcomeView, country, client)
		return err
	})
	return ok, err
}

type ViewRow struct {
	At      time.Time
	Outcome string
	Country string
	Client  string
}

func (s *ViewRepo) ListViews(ctx context.Context, artifactID string, limit int) ([]ViewRow, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT at, outcome, country, client FROM views WHERE artifact_id = ? ORDER BY at DESC, rowid DESC LIMIT ?`, artifactID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ViewRow
	for rows.Next() {
		var v ViewRow
		var at int64
		if err := rows.Scan(&at, &v.Outcome, &v.Country, &v.Client); err != nil {
			return nil, err
		}
		v.At = ts(at)
		out = append(out, v)
	}
	return out, rows.Err()
}

// RecentFailures counts bad-password attempts for an artifact since t.
func (s *ViewRepo) RecentFailures(ctx context.Context, artifactID string, since time.Time) (int, error) {
	var n int
	err := s.DB.QueryRowContext(ctx, `SELECT count(*) FROM views WHERE artifact_id = ? AND outcome = 'bad_password' AND at >= ?`, artifactID, since.Unix()).Scan(&n)
	return n, err
}
