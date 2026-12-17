package store

import (
	"context"
	"errors"
	"fmt"
	"time"
)

// Cleanup deletes expired sessions, views older than viewRetention, and
// expired unused one-time links other than invites. Every statement runs;
// the failures are returned joined.
func (s *Store) Cleanup(ctx context.Context, viewRetention time.Duration) error {
	n := now()
	var errs []error
	for _, q := range []struct {
		what, query string
		arg         int64
	}{
		{"sessions", `DELETE FROM sessions WHERE expires_at <= ?`, n},
		{"views", `DELETE FROM views WHERE at <= ?`, n - int64(viewRetention.Seconds())},
		{"one-time links", `DELETE FROM onetime WHERE used_at IS NULL AND expires_at <= ? AND purpose != 'invite'`, n},
	} {
		if _, err := s.DB.ExecContext(ctx, q.query, q.arg); err != nil {
			errs = append(errs, fmt.Errorf("clean up %s: %w", q.what, err))
		}
	}
	return errors.Join(errs...)
}

type Stats struct {
	Users, Artifacts, Active   int
	LogicalBytes               int64
	StagedBytes, ReservedBytes int64
}

func (s *Store) Stats(ctx context.Context) (Stats, error) {
	var st Stats
	n := now()
	err := s.DB.QueryRowContext(ctx, `SELECT (SELECT count(*) FROM users), (SELECT count(*) FROM artifacts),
		(SELECT count(*) FROM artifacts WHERE revoked = 0 AND admin_revoked = 0 AND (expires_at IS NULL OR expires_at > ?) AND (max_views = 0 OR views < max_views)),
		(SELECT coalesce(sum(size),0) FROM versions),
		(SELECT coalesce(sum(received),0) FROM uploads),
		(SELECT coalesce(sum(size + materialized),0) FROM uploads)`, n).Scan(&st.Users, &st.Artifacts, &st.Active, &st.LogicalBytes, &st.StagedBytes, &st.ReservedBytes)
	return st, err
}
