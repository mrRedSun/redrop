package sharing

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/mrRedSun/redrop/internal/apperr"
	"github.com/mrRedSun/redrop/internal/domain"
	"github.com/mrRedSun/redrop/internal/review"
	"github.com/mrRedSun/redrop/internal/store"
	"github.com/mrRedSun/redrop/pkg/api"
)

// Review rounds as their owner reads them (DESIGN.md "Review guides",
// "Owner API"): status, the event log with a long poll, the folded summary
// and comment resolutions. Other users' artifacts are not found.

// Event page bounds: at most this many events or bytes, but always at
// least one event when any follows the cursor.
const (
	reviewPageEvents = 100
	reviewPageBytes  = 256 << 10
	// ReviewMaxWait is the longest a poll waits for a new event.
	ReviewMaxWait = 20 * time.Second
	// reviewBusyRetry is the Retry-After of a refused poll.
	reviewBusyRetry = 5 * time.Second
)

// ReviewStatus is a round's state and counts.
type ReviewStatus struct {
	ID             string
	Version        int
	State          domain.ReviewState
	ArtifactStatus domain.Status
	Current        bool
	LastSeq        int
	Comments       int
	Answered       int
	Questions      int
	Verdicts       int
	Stops          int
	Base, Head     review.Ref
	DiffSHA256     string
	FinishedAt     *time.Time
	SupersededAt   *time.Time
	ExpiresAt      *time.Time
	PurgeAt        *time.Time
}

// ReviewEventPage is committed events after a cursor, with the round's
// state when they were read.
type ReviewEventPage struct {
	ID             string
	Version        int
	Events         []ReviewEventRecord
	LastSeq        int
	HasMore        bool
	State          domain.ReviewState
	ArtifactStatus domain.Status
}

// ReviewEventRecord is one committed event: its canonical JSON.
type ReviewEventRecord struct {
	Seq   int
	Event json.RawMessage
}

// ReviewEventsQuery selects a page: after is exclusive; wait is how long to
// wait for an event when none follows (0 answers at once).
type ReviewEventsQuery struct {
	Version int // 0 = the current version, resolved once
	After   int
	Wait    time.Duration
}

// ReviewSummary is the folded round joined to its guide.
type ReviewSummary struct {
	ID         string
	Version    int
	State      domain.ReviewState
	Head       review.Ref
	DiffSHA256 string
	review.Summary
}

// ReviewResolution is a comment's owner resolution.
type ReviewResolution struct {
	ID         string
	Version    int
	Comment    string
	ResolvedAt *time.Time
}

// ownedReview loads the actor's review artifact and resolves the version.
func (s *Reviews) ownedReview(ctx context.Context, actor Actor, id string, version int) (*store.Artifact, int, error) {
	a, err := s.owned(ctx, actor, id)
	if err != nil {
		return nil, 0, err
	}
	if !KindOf(a).ReviewPage() {
		return nil, 0, apperr.Conflict("artifact %s is not a review guide", a.ID).WithCode(api.CodeNotReview)
	}
	switch {
	case version < 0:
		return nil, 0, apperr.Invalid("invalid version")
	case version == 0:
		version = a.CurrentVersion
	}
	return a, version, nil
}

// ReviewStatus returns a round's state and counts.
func (s *Reviews) ReviewStatus(ctx context.Context, actor Actor, id string, version int) (ReviewStatus, error) {
	a, version, err := s.ownedReview(ctx, actor, id, version)
	if err != nil {
		return ReviewStatus{}, err
	}
	r, err := s.loadRound(ctx, a.ID, version)
	if err != nil {
		return ReviewStatus{}, err
	}
	g := r.checked.Guide
	st := ReviewStatus{
		ID: a.ID, Version: version, State: r.row.State, ArtifactStatus: a.Status(time.Now()), Current: version == a.CurrentVersion,
		LastSeq: r.state.LastSeq, Comments: r.state.LiveComments(), Answered: len(r.state.Answers), Verdicts: len(r.state.Verdicts),
		Stops: len(g.Stops), Base: g.Base, Head: g.Head, DiffSHA256: g.DiffSHA256,
		FinishedAt: r.row.FinishedAt, SupersededAt: r.row.SupersededAt, ExpiresAt: a.ExpiresAt, PurgeAt: s.purgeAt(a, a.Status(time.Now())),
	}
	for _, stop := range g.Stops {
		st.Questions += len(stop.Questions)
	}
	return st, nil
}

// ReviewEvents returns the events after q.After. With q.Wait, an empty page
// waits up to that long (at most ReviewMaxWait) for a new event, a finish
// or a lifecycle change; stillAuthorized checks the caller again before a
// waited page is sent, so a revoked token gets nothing it waited for.
func (s *Reviews) ReviewEvents(ctx context.Context, actor Actor, id string, q ReviewEventsQuery, stillAuthorized func(context.Context) error) (_ ReviewEventPage, err error) {
	defer func() {
		if err != nil && ctx.Err() != nil {
			err = errRequestEnded
		}
	}()
	if q.After < 0 || q.Wait < 0 || q.Wait > ReviewMaxWait {
		return ReviewEventPage{}, apperr.Invalid("after must be 0 or more, and wait between 0 and %d seconds", int(ReviewMaxWait/time.Second))
	}
	a, version, err := s.ownedReview(ctx, actor, id, q.Version)
	if err != nil {
		return ReviewEventPage{}, err
	}
	var w *reviewWaiter
	if q.Wait > 0 {
		// Subscribe before the first read, so a commit between the read and
		// the wait still wakes it.
		var ok bool
		if w, ok = s.review.waits.subscribe(a.ID, actor.UserID); !ok {
			return ReviewEventPage{}, apperr.Unavailable("too many review waits; retry shortly").WithCode(api.CodeReviewBusy).WithRetryAfter(reviewBusyRetry)
		}
		defer s.review.waits.unsubscribe(w)
	}
	deadline := time.NewTimer(q.Wait)
	defer deadline.Stop()
	for {
		page, err := s.readEventPage(ctx, a, version, q.After)
		if err != nil {
			return ReviewEventPage{}, err
		}
		if len(page.Events) > 0 || w == nil || page.State != domain.ReviewOpen || page.ArtifactStatus == domain.StatusExpired || page.ArtifactStatus == domain.StatusRevoked {
			return page, nil
		}
		select {
		case <-w.wake:
		case <-deadline.C:
			w = nil // one last read, then answer
		case <-s.review.waits.quit:
			w = nil
		case <-ctx.Done():
			return ReviewEventPage{}, errRequestEnded
		}
		if err := stillAuthorized(ctx); err != nil {
			return ReviewEventPage{}, err
		}
		if a, err = s.owned(ctx, actor, id); err != nil {
			return ReviewEventPage{}, err
		}
	}
}

// errRequestEnded answers a long poll whose caller went away: the client
// closed the connection or its deadline passed. Nobody reads the answer, and
// it is not an internal error, so nothing logs it.
var errRequestEnded = apperr.Unavailable("the request ended before an answer").WithCode("request_ended")

// readEventPage reads one consistent page: the round row first, then the
// events after the cursor, which can only be more recent.
func (s *Reviews) readEventPage(ctx context.Context, a *store.Artifact, version, after int) (ReviewEventPage, error) {
	row, err := s.db.Reviews().ReviewRound(ctx, a.ID, version)
	if err != nil {
		return ReviewEventPage{}, apperr.NotFound("review round not found")
	}
	if after > row.LastSeq {
		return ReviewEventPage{}, apperr.Invalid("the cursor is ahead of this round (last sequence %d); use a cursor this round gave", row.LastSeq)
	}
	rows, err := s.db.Reviews().ReviewEvents(ctx, a.ID, version, after, reviewPageEvents+1)
	if err != nil {
		return ReviewEventPage{}, apperr.Internal(err)
	}
	page := ReviewEventPage{ID: a.ID, Version: version, Events: []ReviewEventRecord{}, LastSeq: row.LastSeq, State: row.State, ArtifactStatus: a.Status(time.Now())}
	size := 0
	for i, r := range rows {
		if i == reviewPageEvents || (i > 0 && size+len(r.Payload) > reviewPageBytes) {
			page.HasMore = true
			break
		}
		size += len(r.Payload)
		page.Events = append(page.Events, ReviewEventRecord{Seq: r.Seq, Event: json.RawMessage(r.Payload)})
		page.LastSeq = max(page.LastSeq, r.Seq)
	}
	if n := len(page.Events); n > 0 && page.Events[n-1].Seq < page.LastSeq {
		page.HasMore = true
	}
	return page, nil
}

// ReviewSummary folds a round and joins it to the guide: the latest answer
// beside each question, live comments in creation order and what is still
// open. withResolved keeps resolved comments.
func (s *Reviews) ReviewSummary(ctx context.Context, actor Actor, id string, version int, withResolved bool) (ReviewSummary, error) {
	a, version, err := s.ownedReview(ctx, actor, id, version)
	if err != nil {
		return ReviewSummary{}, err
	}
	r, err := s.loadRound(ctx, a.ID, version)
	if err != nil {
		return ReviewSummary{}, err
	}
	res, err := s.db.Reviews().ReviewResolutions(ctx, a.ID, version)
	if err != nil {
		return ReviewSummary{}, apperr.Internal(err)
	}
	resolved := make(map[string]string, len(res))
	for comment, at := range res {
		resolved[comment] = at.UTC().Format(time.RFC3339)
	}
	g := r.checked.Guide
	return ReviewSummary{ID: a.ID, Version: version, State: r.row.State, Head: g.Head, DiffSHA256: g.DiffSHA256,
		Summary: r.state.Summarize(r.checked, resolved, withResolved)}, nil
}

// ResolveReviewComment marks a live comment of a finished round resolved,
// or clears that; it never reopens the review. It is idempotent.
func (s *Reviews) ResolveReviewComment(ctx context.Context, actor Actor, id string, version int, commentID string, resolved bool) (ReviewResolution, error) {
	if version < 1 {
		return ReviewResolution{}, apperr.Invalid("resolving a comment needs the version it belongs to")
	}
	a, version, err := s.ownedReview(ctx, actor, id, version)
	if err != nil {
		return ReviewResolution{}, err
	}
	r, err := s.loadRound(ctx, a.ID, version)
	if err != nil {
		return ReviewResolution{}, err
	}
	if r.state.Comment(commentID) == nil {
		return ReviewResolution{}, apperr.NotFound("comment not found")
	}
	at, err := s.db.Reviews().SetReviewResolution(ctx, a.ID, version, commentID, resolved)
	switch {
	case err == nil:
	case errors.Is(err, store.ErrNotFinished):
		return ReviewResolution{}, apperr.Conflict("comments are resolved once the reviewer has finished the round").WithCode(api.CodeReviewOpen)
	default:
		return ReviewResolution{}, mapStore(err)
	}
	return ReviewResolution{ID: a.ID, Version: version, Comment: commentID, ResolvedAt: at}, nil
}

// EndReviewWaits ends every owner long poll and refuses new ones. The server
// calls it when it starts shutting down.
func (s *Reviews) EndReviewWaits() { s.review.waits.shutdown() }
