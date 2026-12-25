package store

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/mrRedSun/redrop/internal/domain"
)

// Review rounds (DESIGN.md "Review guides"). Each version of a review
// artifact has one round: open until the reviewer finishes it or a newer
// version supersedes it. Its event log is the only record of responses.

var (
	// ErrReviewKind: an artifact's versions are all reviews or none.
	ErrReviewKind = errors.New("review artifacts keep review versions only")
	// ErrReviewOpen: publishing over (or rolling back from) an open round.
	ErrReviewOpen = errors.New("the current review round is open")
	// ErrReviewFinished: supersede was asked for a round that is finished.
	ErrReviewFinished = errors.New("the review round is finished")
	// ErrStaleVersion: the current version is not the one expected.
	ErrStaleVersion = errors.New("the current version changed")
	// ErrStaleState: the round's last sequence number is not the one expected.
	ErrStaleState = errors.New("the review round changed")
	// ErrRoundClosed: the round is finished or superseded.
	ErrRoundClosed = errors.New("the review round takes no responses")
	// ErrAccessChanged: the artifact was revoked, expired, or its access
	// generation moved (password change, rotation) since access was decided.
	ErrAccessChanged = errors.New("access to the artifact changed")
	// ErrEventTaken: the event id is already committed in this round.
	ErrEventTaken = errors.New("the event id is already committed")
	// ErrNotFinished: owner resolutions need a finished round.
	ErrNotFinished = errors.New("the review round is not finished")
)

// ReviewPublish guards a new review version: the version the publisher
// read as current, and whether an open round may be superseded.
type ReviewPublish struct {
	ExpectCurrent int
	Supersede     bool
}

// ReviewRound is one version's round.
type ReviewRound struct {
	ArtifactID   string
	Version      int
	State        domain.ReviewState
	LastSeq      int
	EventBytes   int64
	CreatedAt    time.Time
	FinishedAt   *time.Time
	SupersededAt *time.Time
}

// ReviewEvent is one committed event row. Payload is the event's canonical
// JSON, written by internal/review.
type ReviewEvent struct {
	Seq         int
	EventID     string
	RequestHash string
	Type        string
	At          time.Time
	Payload     []byte
}

func ms(t time.Time) int64 { return t.UnixMilli() }

// checkReviewClass refuses a version whose kind would mix reviews with
// other kinds on one artifact, in either direction: a review version only on
// a review artifact, and the other way round.
func checkReviewClass(ctx context.Context, tx *sql.Tx, artifactID string, kind domain.Kind) error {
	var class domain.Class
	if err := tx.QueryRowContext(ctx, `SELECT kind FROM artifacts WHERE id = ?`, artifactID).Scan(&class); err != nil {
		return notFound(err)
	}
	if (class == domain.ClassReview) != (kind == domain.KindReview) {
		return ErrReviewKind
	}
	return nil
}

// prepareReviewVersion applies a review publication's guard inside the
// publishing transaction: the expected current version, then the current
// round. An open round is sealed as superseded only when asked; a finished
// one refuses supersede, so the publisher reads the decision first.
func prepareReviewVersion(ctx context.Context, tx *sql.Tx, artifactID string, guard *ReviewPublish) error {
	if guard == nil {
		return ErrStaleVersion
	}
	var current int
	if err := tx.QueryRowContext(ctx, `SELECT current_version FROM artifacts WHERE id = ?`, artifactID).Scan(&current); err != nil {
		return notFound(err)
	}
	if current != guard.ExpectCurrent {
		return ErrStaleVersion
	}
	var state domain.ReviewState
	err := tx.QueryRowContext(ctx, `SELECT state FROM review_rounds WHERE artifact_id = ? AND version = ?`, artifactID, current).Scan(&state)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	switch {
	case state == domain.ReviewOpen && !guard.Supersede:
		return ErrReviewOpen
	case state == domain.ReviewFinished && guard.Supersede:
		return ErrReviewFinished
	}
	_, err = tx.ExecContext(ctx, `UPDATE review_rounds SET state = ?, superseded_at = ? WHERE artifact_id = ? AND state = ?`,
		domain.ReviewSuperseded, now(), artifactID, domain.ReviewOpen)
	return err
}

func insertReviewRound(ctx context.Context, tx *sql.Tx, artifactID string, version int) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO review_rounds (artifact_id, version, state, created_at) VALUES (?,?,?,?)`, artifactID, version, domain.ReviewOpen, now())
	return err
}

// checkRollback refuses to leave an open round through a generic change of
// the current version: new responses need the current, open version.
func checkRollback(ctx context.Context, tx *sql.Tx, artifactID string) error {
	var open bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM review_rounds r JOIN artifacts a ON a.id = r.artifact_id
		WHERE r.artifact_id = ? AND r.version = a.current_version AND r.state = ?)`, artifactID, domain.ReviewOpen).Scan(&open); err != nil {
		return err
	}
	if open {
		return ErrReviewOpen
	}
	return nil
}

const reviewRoundSelect = `SELECT artifact_id, version, state, last_seq, event_bytes, created_at, finished_at, superseded_at FROM review_rounds`

// ReviewRound returns a retained version's round.
func (s *ReviewRepo) ReviewRound(ctx context.Context, artifactID string, version int) (*ReviewRound, error) {
	var r ReviewRound
	var created int64
	var finished, superseded sql.NullInt64
	err := s.DB.QueryRowContext(ctx, reviewRoundSelect+` WHERE artifact_id = ? AND version = ?`, artifactID, version).
		Scan(&r.ArtifactID, &r.Version, &r.State, &r.LastSeq, &r.EventBytes, &created, &finished, &superseded)
	if err != nil {
		return nil, notFound(err)
	}
	r.CreatedAt, r.FinishedAt, r.SupersededAt = ts(created), tsp(finished), tsp(superseded)
	return &r, nil
}

// ReviewEvents returns up to limit events of a round after seq, in order.
func (s *ReviewRepo) ReviewEvents(ctx context.Context, artifactID string, version, after, limit int) ([]ReviewEvent, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT seq, event_id, request_hash, type, at, payload FROM review_events
		WHERE artifact_id = ? AND version = ? AND seq > ? ORDER BY seq LIMIT ?`, artifactID, version, after, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ReviewEvent
	for rows.Next() {
		var e ReviewEvent
		var at int64
		var payload string
		if err := rows.Scan(&e.Seq, &e.EventID, &e.RequestHash, &e.Type, &at, &payload); err != nil {
			return nil, err
		}
		e.At, e.Payload = time.UnixMilli(at).UTC(), []byte(payload)
		out = append(out, e)
	}
	return out, rows.Err()
}

// ReviewAppend is one event to commit.
type ReviewAppend struct {
	ArtifactID  string
	Version     int
	AccessGen   int // the access generation the visitor's access was decided on
	ExpectedSeq int
	EventID     string
	RequestHash string
	Type        string
	At          time.Time
	Payload     []byte
	Finishes    bool // review.finished: the round closes with it
}

// AppendReviewEvent commits one event in a short immediate transaction that
// checks again everything the decision relied on: the artifact is not
// revoked or expired and its access generation and current version are
// unchanged, the round is open, and its last sequence number is the
// expected one. The event gets the next sequence number.
func (s *ReviewRepo) AppendReviewEvent(ctx context.Context, e ReviewAppend) (int, error) {
	seq := 0
	err := s.Tx(ctx, func(tx *sql.Tx) error {
		var gen, current, lastSeq int
		var revoked, adminRevoked bool
		var expires sql.NullInt64
		var state domain.ReviewState
		err := tx.QueryRowContext(ctx, `SELECT a.access_gen, a.revoked, a.admin_revoked, a.expires_at, a.current_version, r.state, r.last_seq
			FROM artifacts a JOIN review_rounds r ON r.artifact_id = a.id AND r.version = ? WHERE a.id = ?`, e.Version, e.ArtifactID).
			Scan(&gen, &revoked, &adminRevoked, &expires, &current, &state, &lastSeq)
		if err != nil {
			return notFound(err)
		}
		switch {
		case gen != e.AccessGen || revoked || adminRevoked || (expires.Valid && expires.Int64 <= now()):
			return ErrAccessChanged
		case current != e.Version:
			return ErrStaleVersion
		case state != domain.ReviewOpen:
			return ErrRoundClosed
		case lastSeq != e.ExpectedSeq:
			return ErrStaleState
		}
		seq = lastSeq + 1
		if _, err := tx.ExecContext(ctx, `INSERT INTO review_events (artifact_id, version, seq, event_id, request_hash, type, at, payload) VALUES (?,?,?,?,?,?,?,?)`,
			e.ArtifactID, e.Version, seq, e.EventID, e.RequestHash, e.Type, ms(e.At), string(e.Payload)); err != nil {
			if isConstraint(err, constraintUnique, "review_events.event_id") {
				return ErrEventTaken
			}
			return err
		}
		set := `last_seq = ?, event_bytes = event_bytes + ?`
		args := []any{seq, len(e.Payload)}
		if e.Finishes {
			set += `, state = ?, finished_at = ?`
			args = append(args, domain.ReviewFinished, e.At.Unix())
		}
		_, err = tx.ExecContext(ctx, `UPDATE review_rounds SET `+set+` WHERE artifact_id = ? AND version = ?`, append(args, e.ArtifactID, e.Version)...)
		return err
	})
	return seq, err
}

// ReviewResolutions returns a round's resolved comments and when.
func (s *ReviewRepo) ReviewResolutions(ctx context.Context, artifactID string, version int) (map[string]time.Time, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT comment_id, resolved_at FROM review_resolutions WHERE artifact_id = ? AND version = ?`, artifactID, version)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]time.Time{}
	for rows.Next() {
		var id string
		var at int64
		if err := rows.Scan(&id, &at); err != nil {
			return nil, err
		}
		out[id] = ts(at)
	}
	return out, rows.Err()
}

// SetReviewResolution resolves a comment of a finished round, or clears its
// resolution. It is idempotent: resolving again keeps the first time.
func (s *ReviewRepo) SetReviewResolution(ctx context.Context, artifactID string, version int, commentID string, resolved bool) (*time.Time, error) {
	var at *time.Time
	err := s.Tx(ctx, func(tx *sql.Tx) error {
		var state domain.ReviewState
		if err := tx.QueryRowContext(ctx, `SELECT state FROM review_rounds WHERE artifact_id = ? AND version = ?`, artifactID, version).Scan(&state); err != nil {
			return notFound(err)
		}
		if state != domain.ReviewFinished {
			return ErrNotFinished
		}
		if !resolved {
			_, err := tx.ExecContext(ctx, `DELETE FROM review_resolutions WHERE artifact_id = ? AND version = ? AND comment_id = ?`, artifactID, version, commentID)
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO review_resolutions (artifact_id, version, comment_id, resolved_at) VALUES (?,?,?,?)
			ON CONFLICT (artifact_id, version, comment_id) DO NOTHING`, artifactID, version, commentID, now()); err != nil {
			return err
		}
		var unix int64
		if err := tx.QueryRowContext(ctx, `SELECT resolved_at FROM review_resolutions WHERE artifact_id = ? AND version = ? AND comment_id = ?`, artifactID, version, commentID).Scan(&unix); err != nil {
			return err
		}
		t := ts(unix)
		at = &t
		return nil
	})
	return at, err
}
