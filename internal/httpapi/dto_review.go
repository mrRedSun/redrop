package httpapi

import (
	"github.com/mrRedSun/redrop/internal/domain"
	"github.com/mrRedSun/redrop/internal/review"
	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/pkg/api"
)

// Pure mappings of review results to wire types (see dto.go).

func reviewRefDTO(r review.Ref) api.ReviewRef { return api.ReviewRef{Label: r.Label, SHA: r.SHA} }

func reviewStatusDTO(s sharing.ReviewStatus) api.ReviewStatus {
	return api.ReviewStatus{
		ID: s.ID, Version: s.Version, State: string(s.State), ArtifactStatus: string(s.ArtifactStatus), Current: s.Current, LastSeq: s.LastSeq,
		Comments: s.Comments, Answered: s.Answered, Questions: s.Questions, Verdicts: s.Verdicts, Stops: s.Stops,
		Base: reviewRefDTO(s.Base), Head: reviewRefDTO(s.Head), DiffSHA256: s.DiffSHA256,
		FinishedAt: s.FinishedAt, SupersededAt: s.SupersededAt, ExpiresAt: s.ExpiresAt, PurgeAt: s.PurgeAt,
	}
}

func reviewEventPageDTO(p sharing.ReviewEventPage) api.ReviewEventPage {
	return api.ReviewEventPage{
		ID: p.ID, Version: p.Version, LastSeq: p.LastSeq, HasMore: p.HasMore, State: string(p.State), ArtifactStatus: string(p.ArtifactStatus),
		Events: mapItems(p.Events, func(e sharing.ReviewEventRecord) api.ReviewEventRecord {
			return api.ReviewEventRecord{Seq: e.Seq, Event: e.Event}
		}),
	}
}

func optional(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func reviewTargetDTO(t review.Target) api.ReviewTarget {
	return api.ReviewTarget{Kind: t.Kind, Path: t.Path, Side: string(t.Side), Start: t.Start, End: t.End}
}

func reviewSummaryDTO(s sharing.ReviewSummary) api.ReviewSummary {
	out := api.ReviewSummary{
		ID: s.ID, Version: s.Version, AsOfSeq: s.AsOfSeq, State: string(s.State), Provisional: s.State == domain.ReviewOpen,
		Head: reviewRefDTO(s.Head), DiffSHA256: s.DiffSHA256,
		Reviewer: api.ReviewReviewers{Names: append([]string{}, s.Names...), Verified: false},
		Unanswered: mapItems(s.Unanswered, func(q review.QuestionRef) api.ReviewQuestionRef {
			return api.ReviewQuestionRef{Stop: q.StopID, Question: q.QuestionID}
		}),
		WithoutVerdict:  append([]string{}, s.WithoutVerdict...),
		UnresolvedCount: s.UnresolvedCount,
	}
	if f := s.Finished; f != nil {
		out.Verdict, out.Summary, out.FinishedAt = &f.Verdict, &f.Summary, &f.At
	}
	out.Stops = mapItems(s.Stops, func(st review.SummaryStop) api.ReviewSummaryStop {
		return api.ReviewSummaryStop{
			ID: st.ID, Title: st.Title, Verdict: optional(st.Verdict),
			Answers: mapItems(st.Answers, func(a review.SummaryAnswer) api.ReviewSummaryAnswer {
				return api.ReviewSummaryAnswer{ID: a.QuestionID, Question: a.Question, OptionID: optional(a.OptionID), OptionLabel: optional(a.OptionLabel), Body: a.Body, Name: a.Name}
			}),
			Comments: mapItems(st.Comments, func(c review.SummaryComment) api.ReviewSummaryComment {
				out := api.ReviewSummaryComment{ID: c.ID, Target: reviewTargetDTO(c.Target), OldPath: c.OldPath, Body: c.Body, Name: c.Name,
					CreatedAt: c.CreatedAt, EditedAt: optional(c.EditedAt), ResolvedAt: optional(c.ResolvedAt)}
				if q := c.Quote; q != nil {
					out.Quote = &api.ReviewQuote{Text: q.Text, Truncated: q.Truncated}
				}
				return out
			}),
		}
	})
	return out
}

func reviewResolutionDTO(r sharing.ReviewResolution) api.ReviewResolution {
	return api.ReviewResolution{ID: r.ID, Version: r.Version, Comment: r.Comment, Resolved: r.ResolvedAt != nil, ResolvedAt: r.ResolvedAt}
}
