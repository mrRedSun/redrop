package review

import "fmt"

// State is a round folded from its committed events: what the reviewer has
// said so far. It is rebuilt from the event log, which is the only record;
// nothing else stores responses.
type State struct {
	LastSeq   int
	Events    int // committed events
	Bytes     int // committed canonical event bytes
	Comments  []*Comment
	Answers   map[string]*Answer  // by question id; cleared answers are absent
	Verdicts  map[string]*Verdict // by stop id; cleared verdicts are absent
	Finished  *Finish
	comments  map[string]*Comment // every comment id ever used, deleted included
	eventIDs  map[string]bool
	liveCount int
}

// Comment is a comment as it stands now. Target and Quote never change;
// edits replace Body.
type Comment struct {
	ID        string
	StopID    string
	Target    Target
	Quote     *Quote
	Body      string
	Name      string // unverified, from the event that added it
	CreatedAt string
	EditedAt  string
	Deleted   bool
}

// Answer is a question's latest answer: a chosen option, a note, or both.
type Answer struct {
	StopID, QuestionID string
	OptionID           string // "" without a chosen option
	Body               string // the note; may be empty when an option is chosen
	Name, At           string
}

type Verdict struct {
	StopID, Verdict, Name, At string
}

type Finish struct {
	Verdict, Summary, Name, At string
}

// NewState is an empty round.
func NewState() *State {
	return &State{Answers: map[string]*Answer{}, Verdicts: map[string]*Verdict{}, comments: map[string]*Comment{}, eventIDs: map[string]bool{}}
}

// Fold replays committed events in sequence order.
func Fold(events []Event) *State {
	st := NewState()
	for _, e := range events {
		st.Apply(e)
	}
	return st
}

// Clone is a deep copy that Apply can extend without changing st, which
// other readers may hold.
func (st *State) Clone() *State {
	c := &State{LastSeq: st.LastSeq, Events: st.Events, Bytes: st.Bytes, liveCount: st.liveCount,
		Answers: make(map[string]*Answer, len(st.Answers)), Verdicts: make(map[string]*Verdict, len(st.Verdicts)),
		comments: make(map[string]*Comment, len(st.comments)), eventIDs: make(map[string]bool, len(st.eventIDs))}
	if st.Finished != nil {
		f := *st.Finished
		c.Finished = &f
	}
	for k, v := range st.Answers {
		a := *v
		c.Answers[k] = &a
	}
	for k, v := range st.Verdicts {
		vv := *v
		c.Verdicts[k] = &vv
	}
	for k := range st.eventIDs {
		c.eventIDs[k] = true
	}
	// Comments lists the live and deleted comments in creation order; the
	// map holds the same ones.
	c.Comments = make([]*Comment, 0, len(st.Comments))
	for _, cm := range st.Comments {
		cc := *cm
		c.Comments = append(c.Comments, &cc)
		c.comments[cc.ID] = &cc
	}
	for k, cm := range st.comments {
		if c.comments[k] == nil {
			cc := *cm
			c.comments[k] = &cc
		}
	}
	return c
}

// LiveComments counts comments that are not deleted.
func (st *State) LiveComments() int { return st.liveCount }

// Comment returns a live comment, or nil.
func (st *State) Comment(id string) *Comment {
	if c := st.comments[id]; c != nil && !c.Deleted {
		return c
	}
	return nil
}

// Apply folds one committed event. It is total: an event that no longer
// applies changes nothing, so any stored log replays to the same state.
// Check guards what may be committed.
func (st *State) Apply(e Event) {
	st.LastSeq++
	st.Events++
	st.Bytes += len(e.Canonical())
	st.eventIDs[e.ID] = true
	if st.Finished != nil {
		return
	}
	switch e.Type {
	case TypeCommentAdded:
		if _, used := st.comments[e.CommentID]; used || e.Target == nil {
			return
		}
		c := &Comment{ID: e.CommentID, StopID: e.StopID, Target: *e.Target, Quote: e.Quote, Body: e.Body, Name: e.Name, CreatedAt: e.At}
		st.comments[e.CommentID] = c
		st.Comments = append(st.Comments, c)
		st.liveCount++
	case TypeCommentEdited:
		if c := st.Comment(e.CommentID); c != nil {
			c.Body, c.EditedAt = e.Body, e.At
		}
	case TypeCommentDeleted:
		if c := st.Comment(e.CommentID); c != nil {
			c.Deleted = true
			st.liveCount--
		}
	case TypeAnswerSet:
		if e.OptionID == nil && e.Body == "" {
			delete(st.Answers, e.QuestionID)
		} else {
			a := &Answer{StopID: e.StopID, QuestionID: e.QuestionID, Body: e.Body, Name: e.Name, At: e.At}
			if e.OptionID != nil {
				a.OptionID = *e.OptionID
			}
			st.Answers[e.QuestionID] = a
		}
	case TypeVerdictSet:
		if e.Verdict == nil {
			delete(st.Verdicts, e.StopID)
		} else {
			st.Verdicts[e.StopID] = &Verdict{StopID: e.StopID, Verdict: *e.Verdict, Name: e.Name, At: e.At}
		}
	case TypeReviewFinished:
		st.Finished = &Finish{Verdict: *e.Verdict, Summary: e.Summary, Name: e.Name, At: e.At}
	}
}

// HasEvent reports whether an event id is already committed.
func (st *State) HasEvent(id string) bool { return st.eventIDs[id] }

// Prepare checks a reviewer's event against the guide, the diff and the
// round so far, and completes it: a line comment gets its quote from the
// stored diff. The caller assigns At and commits. Errors are *EventError.
func (st *State) Prepare(c *Checked, e Event) (Event, error) {
	if st.Finished != nil {
		return Event{}, &EventError{Code: RuleFinished, Msg: "the review is finished and can no longer change"}
	}
	if st.eventIDs[e.ID] {
		return Event{}, &EventError{Code: RuleIDReused, Msg: "this event id is already used for another event"}
	}
	stop := func(id string) (*Stop, error) {
		if s := c.Guide.Stop(id); s != nil {
			return s, nil
		}
		return nil, invalid("that stop is not in this guide")
	}
	switch e.Type {
	case TypeCommentAdded:
		s, err := stop(e.StopID)
		if err != nil {
			return Event{}, err
		}
		if _, used := st.comments[e.CommentID]; used {
			return Event{}, &EventError{Code: RuleIDReused, Msg: "this comment id is already used"}
		}
		if st.liveCount >= LiveComments {
			return Event{}, &EventError{Code: RuleFull, Msg: fmt.Sprintf("this review has %d comments, the most it takes; edit or delete one", LiveComments)}
		}
		e.Quote = nil
		if e.Target.Kind == "line" {
			q, err := lineQuote(c, s, e.Target)
			if err != nil {
				return Event{}, err
			}
			e.Quote = q
		}
	case TypeCommentEdited, TypeCommentDeleted:
		if st.Comment(e.CommentID) == nil {
			return Event{}, invalid("that comment no longer exists")
		}
	case TypeAnswerSet:
		s, err := stop(e.StopID)
		if err != nil {
			return Event{}, err
		}
		q := s.Question(e.QuestionID)
		if q == nil {
			return Event{}, invalid("that question is not in this stop")
		}
		if e.OptionID != nil && q.Option(*e.OptionID) == nil {
			return Event{}, invalid("that option is not one of this question's")
		}
	case TypeVerdictSet:
		if _, err := stop(e.StopID); err != nil {
			return Event{}, err
		}
	case TypeReviewFinished:
	default:
		return Event{}, invalid("unknown event type")
	}
	return e, nil
}

func lineQuote(c *Checked, s *Stop, t *Target) (*Quote, error) {
	if !s.Lists(t.Path) {
		return nil, invalid("comment on a file this stop lists")
	}
	f := c.Diff.File(t.Path)
	if f == nil {
		return nil, invalid("the change has no such file")
	}
	lines, ok := f.SelectLines(t.Side, t.Start, t.End)
	if !ok {
		return nil, invalid("choose lines the diff shows, on one side, without gaps")
	}
	q := QuoteLines(lines)
	return &q, nil
}

// Room checks that a round can commit an event of size canonical bytes:
// the last event and FinishReserveBytes are kept for review.finished.
func (st *State) Room(e Event, size int) error {
	events, bytes := RoundEvents, RoundBytes
	if e.Type != TypeReviewFinished {
		events, bytes = RoundEvents-1, RoundBytes-FinishReserveBytes
	}
	if st.Events+1 > events || st.Bytes+size > bytes {
		return &EventError{Code: RuleFull, Msg: "this review has reached its size limit; finish it with a summary"}
	}
	return nil
}
