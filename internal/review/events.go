package review

import (
	"bytes"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/mrRedSun/redrop/internal/textsafe"
)

// Event types, version 1. There is no stop.viewed (navigation is private to
// the tab) and no review.reopened (finish is final; a second round is a new
// version).
const (
	TypeCommentAdded   = "comment.added"
	TypeCommentEdited  = "comment.edited"
	TypeCommentDeleted = "comment.deleted"
	TypeAnswerSet      = "answer.set"
	TypeVerdictSet     = "verdict.set"
	TypeReviewFinished = "review.finished"
)

// Stop and review verdicts.
var (
	StopVerdicts   = []string{"looks-good", "needs-changes", "question"}
	ReviewVerdicts = []string{"approve", "request-changes", "comment"}
)

// eventIDRE is the browser's 22-character random base64url id (132 bits),
// for event ids and comment ids alike.
var eventIDRE = regexp.MustCompile(`^[A-Za-z0-9_-]{22}$`)

// ValidEventID reports an event or comment id.
func ValidEventID(s string) bool { return eventIDRE.MatchString(s) }

// Target is what a comment is about: the stop as a whole, or lines start..end
// of one side of one file the stop lists.
type Target struct {
	Kind  string `json:"kind"` // "stop" or "line"
	Path  string `json:"path,omitempty"`
	Side  Side   `json:"side,omitempty"`
	Start int    `json:"start,omitempty"`
	End   int    `json:"end,omitempty"`
}

// Event is one reviewer response. A request carries no At or Quote: the
// server assigns the time and derives the quote of a line comment from the
// stored diff. Name is the reviewer's optional, unverified display name.
type Event struct {
	V          int
	Type       string
	ID         string
	At         string // RFC 3339 UTC, milliseconds; committed events only
	Name       string
	CommentID  string
	StopID     string
	QuestionID string
	OptionID   *string // answer.set: the chosen option, nil for none
	Target     *Target
	Quote      *Quote // committed line comments only
	Body       string
	Verdict    *string // nil clears a stop verdict
	Summary    string
}

// MarshalJSON writes an event in its one canonical form: v, type, id, at,
// name, then the type's own fields in a fixed order. The stored payload and
// the request hash are these bytes.
func (e Event) MarshalJSON() ([]byte, error) {
	var b bytes.Buffer
	b.WriteByte('{')
	first := true
	field := func(key string, v any) {
		if !first {
			b.WriteByte(',')
		}
		first = false
		writeJSON(&b, key)
		b.WriteByte(':')
		writeJSON(&b, v)
	}
	field("v", e.V)
	field("type", e.Type)
	field("id", e.ID)
	if e.At != "" {
		field("at", e.At)
	}
	if e.Name != "" {
		field("name", e.Name)
	}
	switch e.Type {
	case TypeCommentAdded:
		field("commentId", e.CommentID)
		field("stopId", e.StopID)
		field("target", e.Target)
		if e.Quote != nil {
			field("quote", e.Quote)
		}
		field("body", e.Body)
	case TypeCommentEdited:
		field("commentId", e.CommentID)
		field("body", e.Body)
	case TypeCommentDeleted:
		field("commentId", e.CommentID)
	case TypeAnswerSet:
		field("stopId", e.StopID)
		field("questionId", e.QuestionID)
		field("optionId", e.OptionID)
		field("body", e.Body)
	case TypeVerdictSet:
		field("stopId", e.StopID)
		field("verdict", e.Verdict)
	case TypeReviewFinished:
		field("verdict", e.Verdict)
		field("summary", e.Summary)
	}
	b.WriteByte('}')
	return b.Bytes(), nil
}

func writeJSON(b *bytes.Buffer, v any) {
	enc := json.NewEncoder(b)
	enc.SetEscapeHTML(false)
	enc.Encode(v)
	b.Truncate(b.Len() - 1) // Encode's newline
}

// Canonical returns the event's canonical bytes.
func (e Event) Canonical() []byte {
	b, _ := e.MarshalJSON()
	return b
}

// EventError is an event that is malformed or breaks a rule. Code is one of
// the Rule codes.
type EventError struct {
	Code string
	Msg  string
}

func (e *EventError) Error() string { return e.Msg }

// Rule codes: why an event was refused.
const (
	RuleInvalid  = "invalid"     // malformed, or names something the guide doesn't have
	RuleFinished = "finished"    // the round is finished: nothing changes after review.finished
	RuleFull     = "review_full" // the round's event, byte or comment cap is reached
	RuleIDReused = "id_conflict" // an event or comment id already used for something else
)

func invalid(format string, a ...any) error {
	return &EventError{Code: RuleInvalid, Msg: fmt.Sprintf(format, a...)}
}

// eventFields are the members each type allows besides v, type, id, at, name.
var eventFields = map[string][]string{
	TypeCommentAdded:   {"commentId", "stopId", "target", "body"},
	TypeCommentEdited:  {"commentId", "body"},
	TypeCommentDeleted: {"commentId"},
	TypeAnswerSet:      {"stopId", "questionId", "optionId", "body"},
	TypeVerdictSet:     {"stopId", "verdict"},
	TypeReviewFinished: {"verdict", "summary"},
}

// DecodeRequestEvent reads an event a reviewer sends. Text is cleaned like
// feedback (textsafe.Clean) and trimmed; text that was not empty but cleans
// to nothing is refused, so clearing is always explicit.
func DecodeRequestEvent(v *jsonValue) (Event, error) { return decodeEvent(v, false) }

// DecodeCommitted reads a committed event, as the server stores it and the
// owner API returns it. The CLI uses it to refuse malformed or unknown
// events in the stream.
func DecodeCommitted(data []byte) (Event, error) {
	v, err := parseJSON(data, JSONDepth)
	if err != nil {
		return Event{}, invalid("event: %v", err)
	}
	return decodeEvent(v, true)
}

func decodeEvent(v *jsonValue, committed bool) (Event, error) {
	if v == nil || v.kind != jsonObject {
		return Event{}, invalid("an event is a JSON object")
	}
	members := map[string]*jsonValue{}
	for _, m := range v.members {
		members[m.key] = m.value
	}
	var e Event
	var err error
	str := func(key string) string {
		val, ok := members[key]
		if !ok || val.kind != jsonString {
			if err == nil {
				err = invalid("event member %q must be a string", key)
			}
			return ""
		}
		return val.text
	}
	if n := members["v"]; n == nil || n.kind != jsonNumber || n.text != "1" {
		return Event{}, invalid("unsupported event version; this server knows v 1")
	}
	e.V, e.Type, e.ID = EventVersion, str("type"), str("id")
	if err != nil {
		return Event{}, err
	}
	allowed, ok := eventFields[e.Type]
	if !ok {
		return Event{}, invalid("unknown event type")
	}
	known := map[string]bool{"v": true, "type": true, "id": true, "name": true}
	if committed {
		known["at"] = true
		if e.Type == TypeCommentAdded {
			known["quote"] = true
		}
	}
	for _, k := range allowed {
		known[k] = true
	}
	for _, m := range v.members {
		if !known[m.key] {
			return Event{}, invalid("unknown event member %q", truncateRunes(textsafe.Clean(m.key, false), 64))
		}
	}
	for _, k := range allowed {
		if _, ok := members[k]; !ok {
			return Event{}, invalid("%s needs %s", e.Type, k)
		}
	}
	if !ValidEventID(e.ID) {
		return Event{}, invalid("an event id is 22 random base64url characters")
	}
	if committed {
		if e.At = str("at"); err == nil && !ValidTimestamp(e.At) {
			return Event{}, invalid("unreadable event time")
		}
	}
	if err != nil {
		return Event{}, err
	}
	if _, ok := members["name"]; ok {
		raw := str("name")
		if err != nil {
			return Event{}, err
		}
		if e.Name, err = cleanField(raw, false, NameChars, "name", committed); err == nil && e.Name == "" {
			err = invalid("a name, when sent, must not be empty")
		}
		if err != nil {
			return Event{}, err
		}
	}
	switch e.Type {
	case TypeCommentAdded:
		e.CommentID, e.StopID = str("commentId"), str("stopId")
		if e.Body, err = cleanBody(str("body"), err, false, committed); err != nil {
			return Event{}, err
		}
		if e.Target, err = decodeTarget(members["target"]); err != nil {
			return Event{}, err
		}
		if q, ok := members["quote"]; ok {
			if e.Quote, err = decodeQuote(q, e.Target); err != nil {
				return Event{}, err
			}
		} else if committed && e.Target.Kind == "line" {
			return Event{}, invalid("a committed line comment carries its quote")
		}
	case TypeCommentEdited:
		e.CommentID = str("commentId")
		e.Body, err = cleanBody(str("body"), err, false, committed)
	case TypeCommentDeleted:
		e.CommentID = str("commentId")
	case TypeAnswerSet:
		e.StopID, e.QuestionID = str("stopId"), str("questionId")
		if o := members["optionId"]; o.kind != jsonNull {
			id := str("optionId")
			if err == nil && !ValidID(id) {
				err = invalid("unknown option")
			}
			e.OptionID = &id
		}
		e.Body, err = cleanBody(str("body"), err, true, committed)
	case TypeVerdictSet:
		e.StopID = str("stopId")
		e.Verdict, err = decodeVerdict(members["verdict"], StopVerdicts, true)
	case TypeReviewFinished:
		if e.Verdict, err = decodeVerdict(members["verdict"], ReviewVerdicts, false); err == nil {
			e.Summary, err = cleanBody(str("summary"), err, true, committed)
		}
	}
	if err != nil {
		return Event{}, err
	}
	switch {
	case e.CommentID == "" && (e.Type == TypeCommentAdded || e.Type == TypeCommentEdited || e.Type == TypeCommentDeleted),
		e.CommentID != "" && !ValidEventID(e.CommentID):
		return Event{}, invalid("a comment id is 22 random base64url characters")
	case e.StopID != "" && !ValidID(e.StopID), e.QuestionID != "" && !ValidID(e.QuestionID):
		return Event{}, invalid("unknown stop or question")
	}
	return e, nil
}

// cleanField cleans and bounds one text member. A request whose text
// cleans to nothing is refused. A committed event is text the server
// already accepted, possibly under an older cleaning rule; refusing it
// would break the whole round for every reader, so text that now cleans to
// nothing reads as one U+FFFD REPLACEMENT CHARACTER instead.
func cleanField(raw string, multi bool, max int, what string, committed bool) (string, error) {
	s := strings.TrimSpace(textsafe.Clean(raw, multi))
	if utf8.RuneCountInString(s) > max {
		return "", invalid("the %s can have up to %d characters", what, max)
	}
	if s == "" && raw != "" {
		if committed {
			return string(utf8.RuneError), nil
		}
		return "", invalid("the %s has no visible text; send an empty value to clear it", what)
	}
	return s, nil
}

func cleanBody(raw string, prior error, allowEmpty, committed bool) (string, error) {
	if prior != nil {
		return "", prior
	}
	s, err := cleanField(raw, true, ResponseChars, "text", committed)
	if err == nil && s == "" && !allowEmpty {
		err = invalid("write something first")
	}
	return s, err
}

func decodeVerdict(v *jsonValue, allowed []string, nullable bool) (*string, error) {
	if v != nil && v.kind == jsonNull && nullable {
		return nil, nil
	}
	if v != nil && v.kind == jsonString {
		for _, a := range allowed {
			if v.text == a {
				s := a
				return &s, nil
			}
		}
	}
	return nil, invalid("the verdict must be one of %s", strings.Join(allowed, ", "))
}

func decodeTarget(v *jsonValue) (*Target, error) {
	if v == nil || v.kind != jsonObject {
		return nil, invalid("a target is an object")
	}
	ps := &Problems{}
	rd := &reader{file: "", problems: ps}
	kind := ""
	for _, m := range v.members {
		if m.key == "kind" && m.value.kind == jsonString {
			kind = m.value.text
		}
	}
	switch kind {
	case "stop":
		rd.fields(v, "target", []string{"kind"}, nil)
		if ps.Len() > 0 {
			return nil, invalid("a stop target has only its kind")
		}
		return &Target{Kind: "stop"}, nil
	case "line":
		m := rd.fields(v, "target", []string{"kind", "path", "side", "start", "end"}, nil)
		if m == nil || ps.Len() > 0 {
			return nil, invalid("a line target has kind, path, side, start and end")
		}
		gr := &guideReader{*rd}
		t := &Target{Kind: "line", Path: gr.path(m, "path", "target"), Side: gr.side(m, "side", "target"), Start: gr.line(m, "start", "target"), End: gr.line(m, "end", "target")}
		if ps.Len() > 0 || t.End < t.Start || t.End-t.Start >= CommentLines {
			return nil, invalid("choose between 1 and %d lines of one side of a file", CommentLines)
		}
		return t, nil
	}
	return nil, invalid(`a target's kind is "stop" or "line"`)
}

func decodeQuote(v *jsonValue, t *Target) (*Quote, error) {
	if t.Kind != "line" || v == nil || v.kind != jsonObject {
		return nil, invalid("only line comments carry a quote")
	}
	m := map[string]*jsonValue{}
	for _, mem := range v.members {
		m[mem.key] = mem.value
	}
	text, trunc := m["text"], m["truncated"]
	if len(m) != 2 || text == nil || text.kind != jsonString || trunc == nil || trunc.kind != jsonBool || len(text.text) > QuoteBytes {
		return nil, invalid("a quote is {text, truncated}")
	}
	return &Quote{Text: text.text, Truncated: trunc.boolean}, nil
}
