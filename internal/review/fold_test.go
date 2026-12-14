package review

import (
	"encoding/json"
	"fmt"
	"reflect"
	"testing"
)

// roundEvents is a round of n committed events on the tiny guide: comments,
// their edits and deletions, answers and verdicts, in a repeating cycle.
func roundEvents(t testing.TB, n int) [][]byte {
	t.Helper()
	at := "2026-12-14T11:57:19.882Z"
	id := func(prefix string, i int) string { return fmt.Sprintf("%s%021d", prefix, i) }
	var out [][]byte
	for i := 0; len(out) < n; i++ {
		comment := id("c", i)
		for _, e := range []map[string]any{
			{"v": 1, "type": "comment.added", "id": id("a", i), "at": at, "name": "Sam", "commentId": comment, "stopId": "docs", "target": map[string]any{"kind": "stop"}, "body": fmt.Sprintf("Comment %d", i)},
			{"v": 1, "type": "comment.edited", "id": id("b", i), "at": at, "commentId": comment, "body": fmt.Sprintf("Edited %d", i)},
			{"v": 1, "type": "answer.set", "id": id("d", i), "at": at, "stopId": "default-name", "questionId": "spaces", "optionId": nil, "body": fmt.Sprintf("Answer %d", i)},
			{"v": 1, "type": "verdict.set", "id": id("e", i), "at": at, "stopId": "docs", "verdict": []any{"looks-good", nil}[i%2]},
			{"v": 1, "type": "comment.deleted", "id": id("f", i), "at": at, "commentId": id("c", i-1)},
		} {
			b, err := json.Marshal(e)
			if err != nil {
				t.Fatal(err)
			}
			out = append(out, b)
		}
	}
	return out[:n]
}

func decodeAll(t testing.TB, raw [][]byte) []Event {
	t.Helper()
	events := make([]Event, len(raw))
	for i, b := range raw {
		e, err := DecodeCommitted(b)
		if err != nil {
			t.Fatalf("event %d: %v", i, err)
		}
		events[i] = e
	}
	return events
}

// A clone extended with more events equals the fold of them all, and leaves
// the state it was copied from as it was (the fold cache shares it).
func TestStateCloneIsIndependent(t *testing.T) {
	events := decodeAll(t, roundEvents(t, 40))
	g := tinyChecked(t)
	base := Fold(events[:23])
	before := base.Summarize(g, nil, true)
	ext := base.Clone()
	for _, e := range events[23:] {
		ext.Apply(e)
	}
	if !reflect.DeepEqual(ext.Summarize(g, nil, true), Fold(events).Summarize(g, nil, true)) ||
		!reflect.DeepEqual(ext.Project(g.Guide), Fold(events).Project(g.Guide)) ||
		ext.LastSeq != 40 || ext.LiveComments() != Fold(events).LiveComments() {
		t.Fatal("an extended clone differs from the full fold")
	}
	if !reflect.DeepEqual(base.Summarize(g, nil, true), before) || base.LastSeq != 23 || base.HasEvent(events[30].ID) {
		t.Fatal("extending the clone changed the original")
	}
}

// The cost the round cache (internal/sharing reviewFolds) saves: reading a
// full round decodes and folds every event; extending a cached fold copies
// it and applies one.
func BenchmarkFoldFullRound(b *testing.B) {
	raw := roundEvents(b, RoundEvents)
	for b.Loop() {
		Fold(decodeAll(b, raw))
	}
}

func BenchmarkFoldExtendByOne(b *testing.B) {
	raw := roundEvents(b, RoundEvents)
	base := Fold(decodeAll(b, raw[:RoundEvents-1]))
	for b.Loop() {
		st := base.Clone()
		st.Apply(decodeAll(b, raw[RoundEvents-1:])[0])
	}
}
