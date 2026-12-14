package review

// Read models of a round: the reviewer's projection (camelCase, the page's
// wire format) and the owner's summary (folded and joined to the guide).

// Projection is a round's current state as the review page receives it:
// live comments in creation order, answers and verdicts in guide order and
// the finish. Deleted comments, edited text and cleared values are absent.
type Projection struct {
	Comments []ProjectedComment `json:"comments"`
	Answers  []ProjectedAnswer  `json:"answers"`
	Verdicts []ProjectedVerdict `json:"verdicts"`
	Finished *ProjectedFinish   `json:"finished"`
}

type ProjectedComment struct {
	CommentID string  `json:"commentId"`
	StopID    string  `json:"stopId"`
	Target    Target  `json:"target"`
	Quote     *Quote  `json:"quote,omitempty"`
	Body      string  `json:"body"`
	Name      string  `json:"name,omitempty"`
	CreatedAt string  `json:"createdAt"`
	EditedAt  *string `json:"editedAt"`
}

type ProjectedAnswer struct {
	StopID     string  `json:"stopId"`
	QuestionID string  `json:"questionId"`
	OptionID   *string `json:"optionId"`
	Body       string  `json:"body"`
	Name       string  `json:"name,omitempty"`
	At         string  `json:"at"`
}

type ProjectedVerdict struct {
	StopID  string `json:"stopId"`
	Verdict string `json:"verdict"`
	Name    string `json:"name,omitempty"`
	At      string `json:"at"`
}

type ProjectedFinish struct {
	Verdict string `json:"verdict"`
	Summary string `json:"summary"`
	Name    string `json:"name,omitempty"`
	At      string `json:"at"`
}

// Project builds the projection, ordering answers and verdicts as the guide
// does.
func (st *State) Project(g *Guide) Projection {
	p := Projection{Comments: []ProjectedComment{}, Answers: []ProjectedAnswer{}, Verdicts: []ProjectedVerdict{}}
	for _, c := range st.Comments {
		if c.Deleted {
			continue
		}
		pc := ProjectedComment{CommentID: c.ID, StopID: c.StopID, Target: c.Target, Quote: c.Quote, Body: c.Body, Name: c.Name, CreatedAt: c.CreatedAt}
		if c.EditedAt != "" {
			at := c.EditedAt
			pc.EditedAt = &at
		}
		p.Comments = append(p.Comments, pc)
	}
	for _, s := range g.Stops {
		if v := st.Verdicts[s.ID]; v != nil {
			p.Verdicts = append(p.Verdicts, ProjectedVerdict{StopID: s.ID, Verdict: v.Verdict, Name: v.Name, At: v.At})
		}
		for _, q := range s.Questions {
			if a := st.Answers[q.ID]; a != nil {
				pa := ProjectedAnswer{StopID: s.ID, QuestionID: q.ID, Body: a.Body, Name: a.Name, At: a.At}
				if a.OptionID != "" {
					option := a.OptionID
					pa.OptionID = &option
				}
				p.Answers = append(p.Answers, pa)
			}
		}
	}
	if f := st.Finished; f != nil {
		p.Finished = &ProjectedFinish{Verdict: f.Verdict, Summary: f.Summary, Name: f.Name, At: f.At}
	}
	return p
}

// Summary is the owner's read of a round: the fold grouped by guide order,
// with question text beside the latest answer, live comments in creation
// order with their targets and quotes, and what is still open. Every text
// field the reviewer wrote is untrusted.
type Summary struct {
	AsOfSeq         int
	Names           []string // distinct unverified display names, in first use order
	Finished        *Finish
	Stops           []SummaryStop
	Unanswered      []QuestionRef
	WithoutVerdict  []string
	UnresolvedCount int
}

type SummaryStop struct {
	ID       string
	Title    string
	Verdict  string // "" when none
	Answers  []SummaryAnswer
	Comments []SummaryComment
}

// SummaryAnswer is a question with its latest answer: the chosen option
// (with its label from the guide) and the note.
type SummaryAnswer struct {
	QuestionID, Question  string
	OptionID, OptionLabel string // "" without a chosen option
	Body, Name            string
}

type SummaryComment struct {
	ID         string
	Target     Target
	OldPath    string // for a renamed file's lines, the path before the rename
	Quote      *Quote
	Body       string
	Name       string
	CreatedAt  string
	EditedAt   string
	ResolvedAt string // "" while unresolved
}

type QuestionRef struct {
	StopID, QuestionID string
}

// Summarize joins st to the guide and diff. resolved maps comment ids to
// their owner resolution time; withResolved keeps resolved comments.
func (st *State) Summarize(c *Checked, resolved map[string]string, withResolved bool) Summary {
	sum := Summary{AsOfSeq: st.LastSeq, Finished: st.Finished, Stops: []SummaryStop{}, Unanswered: []QuestionRef{}, WithoutVerdict: []string{}}
	names := map[string]bool{}
	addName := func(n string) {
		if n != "" && !names[n] {
			names[n] = true
			sum.Names = append(sum.Names, n)
		}
	}
	byStop := map[string][]SummaryComment{}
	for _, cm := range st.Comments {
		if cm.Deleted {
			continue
		}
		addName(cm.Name)
		at := resolved[cm.ID]
		if at == "" {
			sum.UnresolvedCount++
		} else if !withResolved {
			continue
		}
		sc := SummaryComment{ID: cm.ID, Target: cm.Target, Quote: cm.Quote, Body: cm.Body, Name: cm.Name, CreatedAt: cm.CreatedAt, EditedAt: cm.EditedAt, ResolvedAt: at}
		if f := c.Diff.File(cm.Target.Path); f != nil && cm.Target.Kind == "line" && f.OldPath != "" && f.OldPath != f.Path {
			sc.OldPath = f.OldPath
		}
		byStop[cm.StopID] = append(byStop[cm.StopID], sc)
	}
	for _, s := range c.Guide.Stops {
		ss := SummaryStop{ID: s.ID, Title: s.Title, Answers: []SummaryAnswer{}, Comments: byStop[s.ID]}
		if ss.Comments == nil {
			ss.Comments = []SummaryComment{}
		}
		if v := st.Verdicts[s.ID]; v != nil {
			ss.Verdict = v.Verdict
			addName(v.Name)
		} else {
			sum.WithoutVerdict = append(sum.WithoutVerdict, s.ID)
		}
		for _, q := range s.Questions {
			if a := st.Answers[q.ID]; a != nil {
				sa := SummaryAnswer{QuestionID: q.ID, Question: q.Text, OptionID: a.OptionID, Body: a.Body, Name: a.Name}
				if o := q.Option(a.OptionID); o != nil {
					sa.OptionLabel = o.Label
				}
				ss.Answers = append(ss.Answers, sa)
				addName(a.Name)
			} else {
				sum.Unanswered = append(sum.Unanswered, QuestionRef{StopID: s.ID, QuestionID: q.ID})
			}
		}
		sum.Stops = append(sum.Stops, ss)
	}
	if st.Finished != nil {
		addName(st.Finished.Name)
	}
	return sum
}
