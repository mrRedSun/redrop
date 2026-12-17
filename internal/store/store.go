// Package store is redrop's SQLite persistence layer.
package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/mrRedSun/redrop/internal/ids"
	_ "modernc.org/sqlite"
)

var ErrNotFound = errors.New("not found")

// SchemaTooNewError is returned by Open for a database written by a newer
// redrop: its schema version is above every migration this build knows.
// Opening it anyway could undo what the newer schema records (such as
// administrator revocations) or serve review guides as plain bundles.
type SchemaTooNewError struct {
	Version   int // the database's schema version
	Supported int // the newest schema version this build knows
}

func (e *SchemaTooNewError) Error() string {
	return fmt.Sprintf("database schema version %d is newer than this redrop supports (%d): run the newer redrop release, or restore a backup taken before the upgrade", e.Version, e.Supported)
}

// Is makes errors.Is(err, ErrSchemaTooNew) match any SchemaTooNewError.
func (e *SchemaTooNewError) Is(target error) bool { return target == ErrSchemaTooNew }

// ErrSchemaTooNew matches every SchemaTooNewError.
var ErrSchemaTooNew = errors.New("database schema is newer than this redrop supports")

// conn is what every repository shares: the database handle and the
// transaction helper. There is no other shared state.
type conn struct {
	DB *sql.DB
	// newSlug mints artifact slugs; tests replace it to force collisions.
	newSlug func() string
}

// Tx runs fn in a transaction.
func (c *conn) Tx(ctx context.Context, fn func(*sql.Tx) error) error {
	tx, err := c.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	if err := fn(tx); err != nil {
		tx.Rollback()
		return err
	}
	return tx.Commit()
}

// The domain repositories. Each owns the tables of one concept and shares
// the one connection; none holds other state.
type (
	// ArtifactRepo: artifacts, their versions and files, and the blob
	// references those files hold.
	ArtifactRepo struct{ *conn }
	// ViewRepo: the access log and view counters.
	ViewRepo struct{ *conn }
	// UploadRepo: open uploads and the quota checks they reserve against.
	UploadRepo struct{ *conn }
	// UserRepo: accounts, identities, sessions, API tokens and one-time links.
	UserRepo struct{ *conn }
	// MailRepo: the outbound mail queue, bounces and alert state.
	MailRepo struct{ *conn }
	// ReviewRepo: review rounds, their events and resolutions.
	ReviewRepo struct{ *conn }
	// ReportRepo: abuse reports and the moderation audit log.
	ReportRepo struct{ *conn }
	// FeedbackRepo: viewer comments.
	FeedbackRepo struct{ *conn }
	// TunnelRepo: tunnel artifacts.
	TunnelRepo struct{ *conn }
)

// Store is the SQLite database: one connection pool, one repository per
// domain (reach them through Artifacts(), Uploads(), ...), and the
// cross-domain maintenance (Cleanup, Stats, Backup). The repositories are
// embedded, so store.X calls keep working while callers move to the
// repository accessors.
type Store struct {
	*conn
	*ArtifactRepo
	*ViewRepo
	*UploadRepo
	*UserRepo
	*MailRepo
	*ReviewRepo
	*ReportRepo
	*FeedbackRepo
	*TunnelRepo
}

func newStore(db *sql.DB) *Store {
	c := &conn{DB: db, newSlug: ids.Slug}
	return &Store{
		conn:         c,
		ArtifactRepo: &ArtifactRepo{c},
		ViewRepo:     &ViewRepo{c},
		UploadRepo:   &UploadRepo{c},
		UserRepo:     &UserRepo{c},
		MailRepo:     &MailRepo{c},
		ReviewRepo:   &ReviewRepo{c},
		ReportRepo:   &ReportRepo{c},
		FeedbackRepo: &FeedbackRepo{c},
		TunnelRepo:   &TunnelRepo{c},
	}
}

func (s *Store) Artifacts() *ArtifactRepo { return s.ArtifactRepo }
func (s *Store) Views() *ViewRepo         { return s.ViewRepo }
func (s *Store) Uploads() *UploadRepo     { return s.UploadRepo }
func (s *Store) Users() *UserRepo         { return s.UserRepo }
func (s *Store) Mail() *MailRepo          { return s.MailRepo }
func (s *Store) Reviews() *ReviewRepo     { return s.ReviewRepo }
func (s *Store) Reports() *ReportRepo     { return s.ReportRepo }
func (s *Store) Feedback() *FeedbackRepo  { return s.FeedbackRepo }
func (s *Store) Tunnels() *TunnelRepo     { return s.TunnelRepo }

// Open opens (and migrates) the database at path.
func Open(path string) (*Store, error) {
	dsn := "file:" + path + "?_pragma=foreign_keys(1)&_pragma=journal_mode(WAL)&_pragma=busy_timeout(10000)&_pragma=synchronous(NORMAL)&_txlock=immediate"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(8)
	s := newStore(db)
	if err := s.migrate(context.Background()); err != nil {
		db.Close()
		return nil, err
	}
	return s, nil
}

func (s *Store) Close() error { return s.DB.Close() }

func (s *Store) migrate(ctx context.Context) error {
	var v int
	if err := s.DB.QueryRowContext(ctx, "PRAGMA user_version").Scan(&v); err != nil {
		return err
	}
	if v > len(migrations) {
		return &SchemaTooNewError{Version: v, Supported: len(migrations)}
	}
	for i := v; i < len(migrations); i++ {
		tx, err := s.DB.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, migrations[i]); err != nil {
			tx.Rollback()
			return fmt.Errorf("migration %d: %w", i+1, err)
		}
		if _, err := tx.ExecContext(ctx, fmt.Sprintf("PRAGMA user_version = %d", i+1)); err != nil {
			tx.Rollback()
			return err
		}
		if err := tx.Commit(); err != nil {
			return err
		}
	}
	return nil
}

// Backup writes a consistent copy of the database to path.
func (s *Store) Backup(ctx context.Context, path string) error {
	_, err := s.DB.ExecContext(ctx, "VACUUM INTO ?", path)
	return err
}

func now() int64 { return time.Now().Unix() }

func ts(v int64) time.Time { return time.Unix(v, 0).UTC() }

func tsp(v sql.NullInt64) *time.Time {
	if !v.Valid {
		return nil
	}
	t := ts(v.Int64)
	return &t
}

func nullTime(t *time.Time) sql.NullInt64 {
	if t == nil {
		return sql.NullInt64{}
	}
	return sql.NullInt64{Int64: t.Unix(), Valid: true}
}

func nullBool(b *bool) sql.NullBool {
	if b == nil {
		return sql.NullBool{}
	}
	return sql.NullBool{Bool: *b, Valid: true}
}

func notFound(err error) error {
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	return err
}
