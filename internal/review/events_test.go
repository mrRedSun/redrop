package review

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
)

func tinyChecked(t testing.TB) *Checked {
	t.Helper()
	c, err := Check(readFixture(t, "tiny-guide.json"), readFixture(t, "tiny.diff"))
	if err != nil {
		t.Fatal(err)
	}
	return c
}

type eventFixtures struct {
	Cases []struct {
		Name  string            `json:"name"`
		OK    bool              `json:"ok"`
		Event json.RawMessage   `json:"event"`
		Want  map[string]string `json:"want"`
	} `json:"cases"`
	Quotes []struct {
		Target Target `json:"target"`
		Quote  *Quote `json:"quote"`
	} `json:"quotes"`
}

func loadEventFixtures(t testing.TB) eventFixtures {
	var f eventFixtures
	if err := json.Unmarshal(readFixture(t, "events.json"), &f); err != nil {
		t.Fatal(err)
	}
	return f
}

func TestSharedEventFixtures(t *testing.T) {
	f := loadEventFixtures(t)
	for _, c := range f.Cases {
		t.Run(c.Name, func(t *testing.T) {
			e, err := DecodeCommitted(c.Event)
			if (err == nil) != c.OK {
				t.Fatalf("ok=%v, err=%v", c.OK, err)
			}
			if err != nil {
				return
			}
			read := map[string]string{"name": e.Name, "body": e.Body, "summary": e.Summary}
			for k, want := range c.Want {
				if read[k] != want {
					t.Errorf("%s = %q, want %q", k, read[k], want)
				}
			}
			// The canonical form round-trips.
			again, err := DecodeCommitted(e.Canonical())
			if err != nil || !bytes.Equal(again.Canonical(), e.Canonical()) {
				t.Fatalf("canonical round trip: %v\n%s\n%s", err, e.Canonical(), again.Canonical())
			}
		})
	}
	d := tinyChecked(t).Diff
	for _, q := range f.Quotes {
		var got *Quote
		if file := d.File(q.Target.Path); file != nil {
			if lines, ok := file.SelectLines(q.Target.Side, q.Target.Start, q.Target.End); ok {
				qq := QuoteLines(lines)
				got = &qq
			}
		}
		if fmt.Sprint(got) != fmt.Sprint(q.Quote) {
			t.Errorf("quote of %+v = %+v, want %+v", q.Target, got, q.Quote)
		}
	}
}

func TestQuoteIsBoundedOnACharacterBoundary(t *testing.T) {
	long := strings.Repeat("é", QuoteBytes) // two bytes each
	q := QuoteLines([]*DiffLine{{Text: "a" + long}})
	if !q.Truncated || len(q.Text) > QuoteBytes || !strings.HasPrefix(q.Text, "aé") || !utf8Valid(q.Text) {
		t.Fatalf("len %d truncated %v", len(q.Text), q.Truncated)
	}
	if q := QuoteLines([]*DiffLine{{Text: ""}}); q.Text != "" || q.Truncated {
		t.Fatalf("an empty line is an empty quote, not a missing one: %+v", q)
	}
}

func utf8Valid(s string) bool { return strings.ToValidUTF8(s, "\x00") == s }

func appendReq(t testing.TB, version, seq int, event string) AppendRequest {
	t.Helper()
	r, err := DecodeAppendRequest([]byte(fmt.Sprintf(`{"version":%d,"expectedSeq":%d,"event":%s}`, version, seq, event)))
	if err != nil {
		t.Fatalf("decode %s: %v", event, err)
	}
	return r
}

const (
	evID1 = "AAAAAAAAAAAAAAAAAAAAA1"
	evID2 = "AAAAAAAAAAAAAAAAAAAAA2"
	evID3 = "AAAAAAAAAAAAAAAAAAAAA3"
	evID4 = "AAAAAAAAAAAAAAAAAAAAA4"
	cmID1 = "CCCCCCCCCCCCCCCCCCCCC1"
)

// testState keeps the committed log next to the fold.
type testState struct {
	*State
	log []Event
}

// commit runs Prepare and Apply as the server does.
func commit(t testing.TB, st *testState, c *Checked, r AppendRequest) (Event, error) {
	e, err := st.Prepare(c, r.Event)
	if err != nil {
		return Event{}, err
	}
	if err := st.Room(e, len(e.Canonical())); err != nil {
		return Event{}, err
	}
	e.At = "2026-12-14T12:00:00.000Z"
	st.Apply(e)
	st.log = append(st.log, e)
	return e, nil
}

func ruleCode(err error) string {
	var ee *EventError
	if errors.As(err, &ee) {
		return ee.Code
	}
	return ""
}

func TestRequestDecoding(t *testing.T) {
	for _, bad := range []string{
		`{"version":1,"expectedSeq":0}`,
		`{"version":1,"expectedSeq":0,"event":{},"extra":1}`,
		`{"version":1,"expectedSeq":0,"event":{"v":1,"type":"comment.deleted","id":"` + evID1 + `","commentId":"` + cmID1 + `","at":"2026-12-14T12:00:00Z"}}`,
		`{"version":1,"expectedSeq":0,"event":{"v":1,"type":"comment.deleted","id":"` + evID1 + `","commentId":"` + cmID1 + `"}} {}`,
		`{"version":0,"expectedSeq":0,"event":{"v":1,"type":"comment.deleted","id":"` + evID1 + `","commentId":"` + cmID1 + `"}}`,
		`{"Version":1,"expectedSeq":0,"event":{"v":1,"type":"comment.deleted","id":"` + evID1 + `","commentId":"` + cmID1 + `"}}`,
		`{"version":1,"expectedSeq":0,"event":{"v":1,"type":"comment.added","id":"` + evID1 + `","commentId":"` + cmID1 + `","stopId":"docs","target":{"kind":"stop"},"quote":{"text":"x","truncated":false},"body":"x"}}`,
		`{"version":1,"expectedSeq":0,"event":{"v":1,"type":"answer.set","id":"` + evID1 + `","stopId":"docs","questionId":"logo","optionId":null,"body":"x","name":""}}`,
	} {
		if _, err := DecodeAppendRequest([]byte(bad)); err == nil {
			t.Errorf("accepted %s", bad)
		}
	}
	r := appendReq(t, 3, 2, `{"v":1,"type":"comment.added","id":"`+evID1+`","name":" Sam\u202E ","commentId":"`+cmID1+`","stopId":"docs","target":{"kind":"stop"},"body":"  two\r\nlines\u2028here\u0007 "}`)
	if r.Version != 3 || r.ExpectedSeq != 2 || r.Event.Name != "Sam" || r.Event.Body != "two\nlines\nhere" {
		t.Fatalf("%+v", r)
	}
	if _, err := DecodeStateRequest([]byte(`{"version":2}`)); err != nil {
		t.Fatal(err)
	}
	if _, err := DecodeStateRequest([]byte(`{"version":"2"}`)); err == nil {
		t.Fatal("a string version was accepted")
	}
}

func TestRulesAndFold(t *testing.T) {
	c := tinyChecked(t)
	st := &testState{State: NewState()}
	line := `{"kind":"line","path":"greet.go","side":"new","start":5,"end":6}`
	e, err := commit(t, st, c, appendReq(t, 1, 0, `{"v":1,"type":"comment.added","id":"`+evID1+`","commentId":"`+cmID1+`","stopId":"default-name","target":`+line+`,"body":"Why?"}`))
	if err != nil {
		t.Fatal(err)
	}
	if e.Quote == nil || e.Quote.Text != "\tif name == \"\" {\n\t\tname = \"world\"" {
		t.Fatalf("server-derived quote %+v", e.Quote)
	}
	for _, tc := range []struct {
		event, code string
	}{
		{`{"v":1,"type":"comment.added","id":"` + evID2 + `","commentId":"` + cmID1 + `","stopId":"docs","target":{"kind":"stop"},"body":"x"}`, RuleIDReused},
		{`{"v":1,"type":"comment.added","id":"` + evID1 + `","commentId":"DDDDDDDDDDDDDDDDDDDDD1","stopId":"docs","target":{"kind":"stop"},"body":"x"}`, RuleIDReused},
		{`{"v":1,"type":"comment.added","id":"` + evID2 + `","commentId":"DDDDDDDDDDDDDDDDDDDDD1","stopId":"docs","target":` + line + `,"body":"x"}`, RuleInvalid},
		{`{"v":1,"type":"comment.added","id":"` + evID2 + `","commentId":"DDDDDDDDDDDDDDDDDDDDD1","stopId":"default-name","target":{"kind":"line","path":"greet.go","side":"new","start":8,"end":10},"body":"x"}`, RuleInvalid},
		{`{"v":1,"type":"comment.added","id":"` + evID2 + `","commentId":"DDDDDDDDDDDDDDDDDDDDD1","stopId":"nope","target":{"kind":"stop"},"body":"x"}`, RuleInvalid},
		{`{"v":1,"type":"answer.set","id":"` + evID2 + `","stopId":"docs","questionId":"spaces","optionId":null,"body":"x"}`, RuleInvalid},
		{`{"v":1,"type":"answer.set","id":"` + evID2 + `","stopId":"default-name","questionId":"spaces","optionId":"maybe","body":""}`, RuleInvalid},
		{`{"v":1,"type":"comment.edited","id":"` + evID2 + `","commentId":"DDDDDDDDDDDDDDDDDDDDD1","body":"x"}`, RuleInvalid},
	} {
		if _, err := commit(t, st, c, appendReq(t, 1, st.LastSeq, tc.event)); ruleCode(err) != tc.code {
			t.Errorf("%s: %v, want %s", tc.event, err, tc.code)
		}
	}
	steps := []string{
		`{"v":1,"type":"comment.edited","id":"` + evID2 + `","commentId":"` + cmID1 + `","body":"Why this check?"}`,
		`{"v":1,"type":"answer.set","id":"` + evID3 + `","stopId":"default-name","questionId":"spaces","optionId":"exact","body":"Yes"}`,
		`{"v":1,"type":"verdict.set","id":"` + evID4 + `","stopId":"docs","verdict":"looks-good"}`,
	}
	for _, s := range steps {
		if _, err := commit(t, st, c, appendReq(t, 1, st.LastSeq, s)); err != nil {
			t.Fatal(err)
		}
	}
	p := st.Project(c.Guide)
	if len(p.Comments) != 1 || p.Comments[0].Body != "Why this check?" || p.Comments[0].EditedAt == nil || len(p.Answers) != 1 || len(p.Verdicts) != 1 || p.Finished != nil {
		t.Fatalf("projection %+v", p)
	}
	fin := `{"v":1,"type":"review.finished","id":"EEEEEEEEEEEEEEEEEEEEE1","verdict":"comment","summary":"Thanks"}`
	if _, err := commit(t, st, c, appendReq(t, 1, st.LastSeq, fin)); err != nil {
		t.Fatal(err)
	}
	after := `{"v":1,"type":"verdict.set","id":"EEEEEEEEEEEEEEEEEEEEE2","stopId":"docs","verdict":null}`
	if _, err := commit(t, st, c, appendReq(t, 1, st.LastSeq, after)); ruleCode(err) != RuleFinished {
		t.Fatalf("a change after finish: %v", err)
	}
	sum := st.Summarize(c, map[string]string{}, false)
	if a := sum.Stops[0].Answers[0]; a.OptionID != "exact" || a.OptionLabel != "No, only an exact empty name" || a.Body != "Yes" {
		t.Fatalf("answer with an option %+v", a)
	}
	if sum.AsOfSeq != 5 || sum.Finished == nil || sum.UnresolvedCount != 1 || len(sum.Unanswered) != 1 || sum.Unanswered[0].QuestionID != "logo" ||
		strings.Join(sum.WithoutVerdict, ",") != "default-name" || sum.Stops[0].Answers[0].Question == "" || len(sum.Stops[0].Comments) != 1 {
		t.Fatalf("summary %+v", sum)
	}
	resolved := st.Summarize(c, map[string]string{cmID1: "2026-12-14T13:00:00Z"}, false)
	if resolved.UnresolvedCount != 0 || len(resolved.Stops[0].Comments) != 0 {
		t.Fatalf("resolved comments leave the default summary: %+v", resolved)
	}
	if all := st.Summarize(c, map[string]string{cmID1: "x"}, true); len(all.Stops[0].Comments) != 1 {
		t.Fatal("--all keeps resolved comments")
	}
	// The committed log replays to the same projection.
	replayed := Fold(st.log)
	a, _ := json.Marshal(replayed.Project(c.Guide))
	b, _ := json.Marshal(st.Project(c.Guide))
	if !bytes.Equal(a, b) || replayed.LastSeq != st.LastSeq {
		t.Fatalf("replay differs:\n%s\n%s", a, b)
	}
}

func TestAnswersChooseOptionsAndClear(t *testing.T) {
	c := tinyChecked(t)
	st := &testState{State: NewState()}
	answer := func(id, option, body string) error {
		o := "null"
		if option != "" {
			o = `"` + option + `"`
		}
		_, err := commit(t, st, c, appendReq(t, 1, st.LastSeq, `{"v":1,"type":"answer.set","id":"`+id+`","stopId":"default-name","questionId":"spaces","optionId":`+o+`,"body":"`+body+`"}`))
		return err
	}
	if err := answer(evID1, "trim", ""); err != nil {
		t.Fatal(err)
	}
	if a := st.Answers["spaces"]; a == nil || a.OptionID != "trim" || a.Body != "" {
		t.Fatalf("an option without a note: %+v", a)
	}
	p := st.Project(c.Guide)
	if len(p.Answers) != 1 || p.Answers[0].OptionID == nil || *p.Answers[0].OptionID != "trim" {
		t.Fatalf("projection %+v", p.Answers)
	}
	if err := answer(evID2, "", "only a note"); err != nil || st.Answers["spaces"].OptionID != "" {
		t.Fatalf("a note replaces the option: %v %+v", err, st.Answers["spaces"])
	}
	if err := answer(evID3, "", ""); err != nil || st.Answers["spaces"] != nil {
		t.Fatalf("null and empty clear the answer: %v", err)
	}
	if err := answer(evID4, "nope", ""); ruleCode(err) != RuleInvalid {
		t.Fatalf("an unknown option: %v", err)
	}
}

func TestRoomKeepsTheFinish(t *testing.T) {
	st := NewState()
	st.Events = RoundEvents - 1
	if err := st.Room(Event{Type: TypeAnswerSet}, 10); ruleCode(err) != RuleFull {
		t.Fatalf("the last event is kept for the finish: %v", err)
	}
	if err := st.Room(Event{Type: TypeReviewFinished}, 10); err != nil {
		t.Fatal(err)
	}
	st.Events, st.Bytes = 0, RoundBytes-FinishReserveBytes
	if err := st.Room(Event{Type: TypeAnswerSet}, 1); ruleCode(err) != RuleFull {
		t.Fatal("the finish reserve is kept")
	}
	if err := st.Room(Event{Type: TypeReviewFinished}, FinishReserveBytes); err != nil {
		t.Fatal(err)
	}
}

func TestLiveCommentCap(t *testing.T) {
	c := tinyChecked(t)
	st := NewState()
	st.liveCount = LiveComments
	r := appendReq(t, 1, 0, `{"v":1,"type":"comment.added","id":"`+evID1+`","commentId":"`+cmID1+`","stopId":"docs","target":{"kind":"stop"},"body":"x"}`)
	if _, err := st.Prepare(c, r.Event); ruleCode(err) != RuleFull {
		t.Fatalf("%v", err)
	}
}

func TestCanonicalOrder(t *testing.T) {
	v := "looks-good"
	got := string(Event{V: 1, Type: TypeVerdictSet, ID: evID1, At: "2026-12-14T12:00:00.000Z", Name: "<b>", StopID: "docs", Verdict: &v}.Canonical())
	want := `{"v":1,"type":"verdict.set","id":"` + evID1 + `","at":"2026-12-14T12:00:00.000Z","name":"<b>","stopId":"docs","verdict":"looks-good"}`
	if got != want {
		t.Fatalf("\n%s\n%s", got, want)
	}
	if got := string(Event{V: 1, Type: TypeVerdictSet, ID: evID1, StopID: "docs"}.Canonical()); !strings.HasSuffix(got, `"verdict":null}`) {
		t.Fatalf("a cleared verdict is an explicit null: %s", got)
	}
}
