package sharing

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"time"

	"github.com/mrRedSun/redrop/internal/apperr"
	"github.com/mrRedSun/redrop/internal/review"
	"github.com/mrRedSun/redrop/internal/store"
	"github.com/mrRedSun/redrop/pkg/api"
)

// Review rounds as reviewers see them (DESIGN.md "Review guides"): anyone
// who may view the artifact now may load the current round and append to
// it. The caller (the content handler) has decided access with Decide; the
// commit checks the artifact again in its own transaction.

// Codes of refused review requests. They are the content endpoints'
// contract: the page shows a message for each.
const (
	ReviewCodeStaleVersion = "stale_version" // the version is not the current one
	ReviewCodeStaleState   = "stale_state"   // the round changed since expectedSeq
	ReviewCodeFinished     = "finished"      // the round is finished
	ReviewCodeIDConflict   = "id_conflict"   // an id already used for something else
	ReviewCodeFull         = "review_full"   // a cap of the round is reached
	ReviewCodeAccess       = "access_required"
)

// IsReview reports whether a is a review guide.
func IsReview(a *store.Artifact) bool { return a.Kind == api.KindReview }

// ReviewRoundState is what the review page loads: the round's state, its
// last sequence number and its projection.
type ReviewRoundState struct {
	Version int
	State   string
	LastSeq int
	Review  review.Projection
}

// CommittedReviewEvent is an acknowledged event with its place in the round.
type CommittedReviewEvent struct {
	Seq   int
	Event review.Event
}

// reviewRound is a loaded round: the checked guide, the stored rows and the
// fold of the log.
type reviewRound struct {
	row     *store.ReviewRound
	checked *review.Checked
	events  []store.ReviewEvent
	state   *review.State
}

// loadRound reads a retained version's round. The fold comes from the
// cache (reviewFolds) when it is of the round row just read; an older one is
// extended with the events after it; otherwise every event is read and
// folded: a round holds at most review.RoundEvents events and
// review.RoundBytes bytes.
func (s *Service) loadRound(ctx context.Context, artifactID string, version int) (*reviewRound, error) {
	row, err := s.db.ReviewRound(ctx, artifactID, version)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return nil, apperr.NotFound("review round not found")
		}
		return nil, apperr.Internal(err)
	}
	checked, err := s.reviewGuide(ctx, artifactID, version)
	if err != nil {
		return nil, err
	}
	cached := s.reviewFolds.get(row)
	if cached != nil && cached.state.LastSeq == row.LastSeq {
		return &reviewRound{row: row, checked: checked, events: cached.events, state: cached.state}, nil
	}
	after, state, events := 0, review.NewState(), []store.ReviewEvent(nil)
	if cached != nil {
		// Extend a copy: the cached state is shared with other readers.
		after, state, events = cached.state.LastSeq, cached.state.Clone(), cached.events[:len(cached.events):len(cached.events)]
	}
	rows, err := s.db.ReviewEvents(ctx, artifactID, version, after, review.RoundEvents+1)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	for i, r := range rows {
		if r.Seq != after+i+1 {
			return nil, apperr.Internal(fmt.Errorf("review round %s/%d: event %d follows %d", artifactID, version, r.Seq, after+i))
		}
		e, err := review.DecodeCommitted(r.Payload)
		if err != nil {
			return nil, apperr.Internal(err)
		}
		state.Apply(e)
	}
	events = append(events, rows...)
	s.reviewFolds.put(&reviewFold{key: roundKey{artifactID, version}, created: row.CreatedAt, events: events, state: state})
	return &reviewRound{row: row, checked: checked, events: events, state: state}, nil
}

// reviewGuide returns a version's checked guide from the cache, reading the
// two stored members on a miss.
func (s *Service) reviewGuide(ctx context.Context, artifactID string, version int) (*review.Checked, error) {
	guide, err := s.db.FileAt(ctx, artifactID, version, review.GuideMember)
	if err != nil {
		return nil, apperr.NotFound("review guide not found")
	}
	diff, err := s.db.FileAt(ctx, artifactID, version, review.DiffMember)
	if err != nil {
		return nil, apperr.NotFound("review guide not found")
	}
	return s.reviewGuides.load(ctx, guide.Blob, diff.Blob, s.readReviewMembers)
}

// ReviewMember returns a stored member (guide.json or change.diff) of snap,
// a version of a review artifact, or nil.
func (s *Service) ReviewMember(ctx context.Context, snap Snapshot, name string) *store.File {
	if snap.Kind != api.KindReview || (name != review.GuideMember && name != review.DiffMember) {
		return nil
	}
	return s.fileAt(ctx, snap, name)
}

// ReviewGuide is a version's checked guide, for redrop's review page.
func (s *Service) ReviewGuide(ctx context.Context, snap Snapshot) (*review.Checked, error) {
	if snap.Kind != api.KindReview {
		return nil, apperr.NotFound("not a review")
	}
	return s.reviewGuide(ctx, snap.ArtifactID, snap.Version)
}

// ReviewState returns the current round of a for its review page. Only the
// current version takes responses, so only its state is served.
func (s *Service) ReviewState(ctx context.Context, a *store.Artifact, version int) (ReviewRoundState, error) {
	if version != a.CurrentVersion {
		return ReviewRoundState{}, errStaleVersion
	}
	r, err := s.loadRound(ctx, a.ID, version)
	if err != nil {
		return ReviewRoundState{}, err
	}
	return ReviewRoundState{Version: version, State: r.row.State, LastSeq: r.state.LastSeq, Review: r.state.Project(r.checked.Guide)}, nil
}

// AppendReview commits one reviewer event to a's current round. A retried
// event id with the same content returns the original acknowledgment
// (replayed is true), even after the round is finished; the same id with
// other content is refused.
func (s *Service) AppendReview(ctx context.Context, a *store.Artifact, req review.AppendRequest) (_ CommittedReviewEvent, replayed bool, _ error) {
	if req.Version != a.CurrentVersion {
		if replay, ok, err := s.replay(ctx, a.ID, req); ok || err != nil {
			return replay, true, err
		}
		return CommittedReviewEvent{}, false, errStaleVersion
	}
	r, err := s.loadRound(ctx, a.ID, req.Version)
	if err != nil {
		return CommittedReviewEvent{}, false, err
	}
	hash := requestHash(req.Event)
	if r.state.HasEvent(req.Event.ID) {
		c, err := r.replay(req.Event.ID, hash)
		return c, err == nil, err
	}
	switch {
	case r.row.State == api.ReviewFinished:
		return CommittedReviewEvent{}, false, apperr.Conflict("This review is finished and can no longer change.").WithCode(ReviewCodeFinished)
	case r.row.State != api.ReviewOpen:
		return CommittedReviewEvent{}, false, errStaleVersion
	case req.ExpectedSeq != r.state.LastSeq:
		return CommittedReviewEvent{}, false, errStaleState
	}
	e, err := r.state.Prepare(r.checked, req.Event)
	if err != nil {
		return CommittedReviewEvent{}, false, ruleErr(err)
	}
	e.At = s.now().UTC().Format("2006-01-02T15:04:05.000Z")
	payload := e.Canonical()
	if err := r.state.Room(e, len(payload)); err != nil {
		return CommittedReviewEvent{}, false, ruleErr(err)
	}
	at, _ := time.Parse(time.RFC3339Nano, e.At)
	seq, err := s.db.AppendReviewEvent(ctx, store.ReviewAppend{
		ArtifactID: a.ID, Version: req.Version, AccessGen: a.AccessGen, ExpectedSeq: req.ExpectedSeq,
		EventID: e.ID, RequestHash: hash, Type: e.Type, At: at, Payload: payload, Finishes: e.Type == review.TypeReviewFinished,
	})
	if errors.Is(err, store.ErrEventTaken) || errors.Is(err, store.ErrStaleState) || errors.Is(err, store.ErrRoundClosed) {
		// Another request committed first; if it was this same event (a
		// retry racing its original), its acknowledgment is the answer.
		if replay, ok, rerr := s.replay(ctx, a.ID, req); ok || rerr != nil {
			return replay, true, rerr
		}
		if errors.Is(err, store.ErrEventTaken) {
			return CommittedReviewEvent{}, false, errIDConflict
		}
	}
	if err != nil {
		return CommittedReviewEvent{}, false, appendErr(err)
	}
	s.log.Info("review response", "id", a.ID, "version", req.Version, "seq", seq, "type", e.Type)
	s.reviewWaits.wake(a.ID)
	return CommittedReviewEvent{Seq: seq, Event: e}, false, nil
}

var (
	errStaleVersion = apperr.Conflict("This review has a newer version. Reload the page to see it.").WithCode(ReviewCodeStaleVersion)
	errStaleState   = apperr.Conflict("This review changed in another tab or by another person. Reload to see it.").WithCode(ReviewCodeStaleState)
	errIDConflict   = apperr.Conflict("This event id was already used for something else.").WithCode(ReviewCodeIDConflict)
)

// requestHash identifies a request's content: its canonical event bytes.
func requestHash(e review.Event) string {
	sum := sha256.Sum256(e.Canonical())
	return hex.EncodeToString(sum[:])
}

// replay looks for req's event id in its version's round: the original
// acknowledgment when the content matches, an id conflict otherwise, and
// ok false when the id is not committed there.
func (s *Service) replay(ctx context.Context, artifactID string, req review.AppendRequest) (CommittedReviewEvent, bool, error) {
	r, err := s.loadRound(ctx, artifactID, req.Version)
	if err != nil {
		if apperr.Is(err, apperr.KindNotFound) {
			return CommittedReviewEvent{}, false, nil
		}
		return CommittedReviewEvent{}, false, err
	}
	if !r.state.HasEvent(req.Event.ID) {
		return CommittedReviewEvent{}, false, nil
	}
	c, err := r.replay(req.Event.ID, requestHash(req.Event))
	return c, true, err
}

func (r *reviewRound) replay(eventID, hash string) (CommittedReviewEvent, error) {
	for _, row := range r.events {
		if row.EventID != eventID {
			continue
		}
		if row.RequestHash != hash {
			return CommittedReviewEvent{}, errIDConflict
		}
		e, err := review.DecodeCommitted(row.Payload)
		if err != nil {
			return CommittedReviewEvent{}, apperr.Internal(err)
		}
		return CommittedReviewEvent{Seq: row.Seq, Event: e}, nil
	}
	return CommittedReviewEvent{}, errIDConflict
}

// ruleErr maps a refused event (internal/review's rules) to its error.
func ruleErr(err error) error {
	var ee *review.EventError
	if !errors.As(err, &ee) {
		return apperr.Internal(err)
	}
	switch ee.Code {
	case review.RuleFinished:
		return apperr.Conflict("This review is finished and can no longer change.").WithCode(ReviewCodeFinished)
	case review.RuleFull:
		return apperr.Conflict("%s", ee.Msg).WithCode(ReviewCodeFull)
	case review.RuleIDReused:
		return apperr.Conflict("%s", ee.Msg).WithCode(ReviewCodeIDConflict)
	}
	return apperr.Invalid("%s", ee.Msg)
}

// appendErr maps a refused commit: the transaction found something the
// decision relied on had changed.
func appendErr(err error) error {
	switch {
	case errors.Is(err, store.ErrAccessChanged):
		return apperr.Forbidden("Your access to this page has ended. Reload it to continue.").WithCode(ReviewCodeAccess)
	case errors.Is(err, store.ErrStaleState):
		return errStaleState
	case errors.Is(err, store.ErrStaleVersion), errors.Is(err, store.ErrNotFound):
		return errStaleVersion
	case errors.Is(err, store.ErrRoundClosed):
		return apperr.Conflict("This review is finished and can no longer change.").WithCode(ReviewCodeFinished)
	}
	return apperr.Internal(err)
}
