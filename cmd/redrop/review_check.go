package main

import (
	"fmt"
	"regexp"
	"slices"

	"github.com/mrRedSun/redrop/internal/review"
	"github.com/mrRedSun/redrop/pkg/api"
)

// The CLI does not trust the owner API's answers either (DESIGN.md "Review
// guides", "Untrusted text"): every field printed outside a quoted block,
// in plain or JSON output, is checked against its format before anything is
// printed. IDs, states, verdicts, digests and times that don't fit are a
// protocol error (exit 1), never shown; free text goes through terminalText.

var (
	commitSHARE = regexp.MustCompile(`^(?:[0-9a-f]{40}|[0-9a-f]{64})?$`)
	sha256RE    = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

var (
	roundStates    = []string{api.ReviewOpen, api.ReviewFinished, api.ReviewSuperseded}
	artifactStates = []string{api.StatusActive, api.StatusExpired, api.StatusExhausted, api.StatusRevoked}
)

func reviewProtocolErr(format string, a ...any) error {
	return &exitError{code: exitGeneral, err: fmt.Errorf("the server's review answer is malformed: "+format, a...), fields: map[string]any{"code": "protocol"}}
}

func optionalIn(v *string, allowed []string) bool { return v == nil || slices.Contains(allowed, *v) }

func optionalTime(v *string) bool { return v == nil || review.ValidTimestamp(*v) }

// checkReviewStatus checks a status answer for artifact id.
func checkReviewStatus(s *api.ReviewStatus, id string) error {
	switch {
	case s.ID != id || s.Version < 1:
		return reviewProtocolErr("it is for another review")
	case !slices.Contains(roundStates, s.State):
		return reviewProtocolErr("unknown round state")
	case !slices.Contains(artifactStates, s.ArtifactStatus):
		return reviewProtocolErr("unknown artifact status")
	case !sha256RE.MatchString(s.DiffSHA256):
		return reviewProtocolErr("the diff digest is not 64 hex digits")
	case !commitSHARE.MatchString(s.Base.SHA) || !commitSHARE.MatchString(s.Head.SHA):
		return reviewProtocolErr("a commit ID is not 40 or 64 hex digits")
	}
	return nil
}

// checkReviewSummary checks a summary answer for artifact id.
func checkReviewSummary(s *api.ReviewSummary, id string) error {
	switch {
	case s.ID != id || s.Version < 1:
		return reviewProtocolErr("it is for another review")
	case !slices.Contains(roundStates, s.State):
		return reviewProtocolErr("unknown round state")
	case !optionalIn(s.Verdict, review.ReviewVerdicts):
		return reviewProtocolErr("unknown verdict")
	case !sha256RE.MatchString(s.DiffSHA256), !commitSHARE.MatchString(s.Head.SHA):
		return reviewProtocolErr("a digest or commit ID is not hex")
	case !optionalTime(s.FinishedAt):
		return reviewProtocolErr("unreadable finish time")
	}
	for _, st := range s.Stops {
		if !review.ValidID(st.ID) || !optionalIn(st.Verdict, review.StopVerdicts) {
			return reviewProtocolErr("a stop's id or verdict")
		}
		for _, a := range st.Answers {
			if !review.ValidID(a.ID) || (a.OptionID != nil && !review.ValidID(*a.OptionID)) {
				return reviewProtocolErr("a question or option id")
			}
		}
		for _, c := range st.Comments {
			t := c.Target
			validTarget := t.Kind == "stop" || (t.Kind == "line" && (t.Side == "old" || t.Side == "new") && t.Start >= 1 && t.End >= t.Start)
			if !review.ValidEventID(c.ID) || !validTarget || !review.ValidTimestamp(c.CreatedAt) || !optionalTime(c.EditedAt) || !optionalTime(c.ResolvedAt) {
				return reviewProtocolErr("a comment's id, target or times")
			}
		}
	}
	for _, q := range s.Unanswered {
		if !review.ValidID(q.Stop) || !review.ValidID(q.Question) {
			return reviewProtocolErr("an unanswered question's ids")
		}
	}
	for _, stop := range s.WithoutVerdict {
		if !review.ValidID(stop) {
			return reviewProtocolErr("a stop id")
		}
	}
	return nil
}
