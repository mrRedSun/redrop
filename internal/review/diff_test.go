package review

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func mustDiff(t testing.TB, text string) *Diff {
	t.Helper()
	d, err := ParseDiff([]byte(text))
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	return d
}

func TestDiffStructure(t *testing.T) {
	d := mustDiff(t, string(readFixture(t, "tiny.diff")))
	byPath := map[string]*DiffFile{}
	for _, f := range d.Files {
		byPath[f.Path] = f
	}
	for path, want := range map[string]FileStatus{
		"greet.go": StatusModified, "README.md": StatusAdded, "new name.txt": StatusRenamed,
		"legacy.go": StatusDeleted, "logo.png": StatusAdded, "café.txt": StatusModified, "run.sh": StatusModified,
	} {
		if f := byPath[path]; f == nil || f.Status != want {
			t.Errorf("%s: %+v, want %s", path, f, want)
		}
	}
	if f := byPath["new name.txt"]; f.OldPath != "old name.txt" || f.Similarity != 90 || !f.Hunks[0].Lines[1].NoNewline || !f.Hunks[0].Lines[2].NoNewline {
		t.Errorf("rename: %+v", f)
	}
	if f := byPath["legacy.go"]; f.NewPath != "" || f.OldPath != "legacy.go" || f.Row(SideOld, 2) == nil || f.Row(SideNew, 1) != nil {
		t.Errorf("deletion: %+v", f)
	}
	if f := byPath["logo.png"]; !f.Binary || len(f.Hunks) != 0 {
		t.Errorf("binary: %+v", f)
	}
	if f := byPath["run.sh"]; f.OldMode != "100644" || f.NewMode != "100755" || len(f.Hunks) != 0 {
		t.Errorf("mode change: %+v", f)
	}
	g := byPath["greet.go"]
	if l := g.Row(SideNew, 2); l == nil || l.Kind != LineContext || l.Old != 2 {
		t.Errorf("a context line is on both sides: %+v", l)
	}
	if l := g.Row(SideOld, 3); l == nil || l.Kind != LineDel || l.New != 0 {
		t.Errorf("a removed line is old only: %+v", l)
	}
}

func TestDiffRefusals(t *testing.T) {
	ok := "diff --git a/x b/x\nindex 1111111..2222222 100644\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n"
	mustDiff(t, ok)
	mustDiff(t, strings.ReplaceAll(ok, "\n", "\r\n"))
	for name, tc := range map[string]struct{ text, code string }{
		"header paths disagree":      {strings.Replace(ok, "+++ b/x", "+++ b/y", 1), CodeHeader},
		"missing a/ prefix":          {strings.Replace(ok, "--- a/x", "--- x", 1), CodeHeader},
		"--- without +++":            {strings.Replace(ok, "+++ b/x\n", "", 1), CodeHeader},
		"hunk header with letters":   {strings.Replace(ok, "@@ -1 +1 @@", "@@ -a +1 @@", 1), CodeHunkHeader},
		"an empty hunk":              {strings.Replace(ok, "@@ -1 +1 @@\n-a\n+b\n", "@@ -1,0 +1,0 @@\n", 1), CodeHunkHeader},
		"---/+++ without a hunk":     {strings.Replace(ok, "@@ -1 +1 @@\n-a\n+b\n", "", 1), CodeHunkHeader},
		"a line after the last hunk": {ok + "trailing\n", CodeUnexpected},
		"bad mode":                   {"diff --git a/x b/x\nold mode 12\nnew mode 100755\n", CodeHeader},
		"unquoted control":           {"diff --git a/x\x01 b/x\x01\nold mode 100644\nnew mode 100755\n", CodePath},
		"quoted bad utf-8":           {"diff --git \"a/\\377\" \"b/\\377\"\nold mode 100644\nnew mode 100755\n", CodeHeader},
		"a dot segment":              {"diff --git a/./x b/./x\nold mode 100644\nnew mode 100755\n", CodePath},
		"too long a line":            {strings.Replace(ok, "+b", "+"+strings.Repeat("b", DiffLineBytes), 1), CodeTooLarge},
	} {
		_, err := ParseDiff([]byte(tc.text))
		var de *DiffError
		if !errors.As(err, &de) || de.Code != tc.code {
			t.Errorf("%s: %v, want %s", name, err, tc.code)
		}
	}
	if _, err := ParseDiff(make([]byte, DiffBytes+1)); err == nil {
		t.Error("an oversized diff was parsed")
	}
}

func TestAmbiguousHeaderNeedsRenameLines(t *testing.T) {
	renamed := "diff --git a/a b/c b/d e/f\nsimilarity index 100%\nrename from a b/c\nrename to d e/f\n"
	d := mustDiff(t, renamed)
	if f := d.File("d e/f"); f == nil || f.OldPath != "a b/c" {
		t.Fatalf("%+v", d.Files[0])
	}
	if _, err := ParseDiff([]byte("diff --git a/a b/c b/d e/f\nold mode 100644\nnew mode 100755\n")); err == nil {
		t.Fatal("an ambiguous header without rename lines was accepted")
	}
}

func TestSchemaAgreesWithLimits(t *testing.T) {
	var s map[string]any
	if err := json.Unmarshal(Schema, &s); err != nil {
		t.Fatal(err)
	}
	get := func(path ...string) any {
		var v any = s
		for _, k := range path {
			v = v.(map[string]any)[k]
		}
		return v
	}
	stop := []string{"$defs", "stop", "properties"}
	for _, tc := range []struct {
		got  any
		want int
	}{
		{get("properties", "title", "maxLength"), TitleChars},
		{get("properties", "overview", "maxLength"), OverviewChars},
		{get("properties", "tldr", "maxLength"), TLDRChars},
		{get(append(stop, "headline", "maxLength")...), HeadlineChars},
		{get(append(stop, "title", "maxLength")...), TitleChars},
		{get(append(stop, "attention", "oneOf")...).([]any)[1].(map[string]any)["properties"].(map[string]any)["note"].(map[string]any)["maxLength"], AttentionChars},
		{get(append(stop, "excerpts", "items", "properties", "caption", "maxLength")...), CaptionChars},
		{get(append(stop, "files", "items", "properties", "note", "maxLength")...), FileNoteChars},
		{get(append(stop, "notes", "items", "properties", "title", "maxLength")...), NoteTitleChars},
		{get(append(stop, "notes", "items", "properties", "body", "maxLength")...), NoteBodyChars},
		{get(append(stop, "questions", "items", "properties", "text", "maxLength")...), QuestionChars},
		{get(append(stop, "questions", "items", "properties", "context", "maxLength")...), ContextChars},
		{get(append(stop, "questions", "items", "properties", "options", "maxItems")...), OptionsPerQuestion},
		{get(append(stop, "questions", "items", "properties", "options", "items", "properties", "label", "maxLength")...), OptionLabelChars},
		{get(append(stop, "questions", "items", "properties", "options", "items", "properties", "consequence", "maxLength")...), OptionConsequenceChars},
		{get("properties", "stops", "maxItems"), Stops},
		{get(append(stop, "excerpts", "maxItems")...), ExcerptsPerStop},
		{get(append(stop, "files", "maxItems")...), FilesPerStop},
		{get(append(stop, "notes", "maxItems")...), NotesPerStop},
		{get(append(stop, "questions", "maxItems")...), QuestionsPerStop},
		{get(append(stop, "summary", "maxLength")...), SummaryChars},
		{get("$defs", "path", "maxLength"), PathChars},
		{get("$defs", "line", "maximum"), MaxLine},
		{get("$defs", "ref", "properties", "label", "maxLength"), LabelChars},
	} {
		if n, ok := tc.got.(float64); !ok || int(n) != tc.want {
			t.Errorf("schema has %v, Go %d", tc.got, tc.want)
		}
	}
	if get("properties", "format", "const") != Format || get("additionalProperties") != false {
		t.Error("format or closed object")
	}
}

func FuzzParseDiff(f *testing.F) {
	f.Add(readFixture(f, "tiny.diff"))
	f.Add([]byte("diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1 @@\n-a\n-b\n+c\n\\ No newline at end of file\n"))
	f.Add([]byte("diff --git \"a/\\303\\251\" \"b/\\303\\251\"\nnew file mode 100644\n"))
	f.Fuzz(func(t *testing.T, data []byte) {
		d, err := ParseDiff(data)
		if err != nil {
			return
		}
		if len(d.Files) == 0 {
			t.Fatal("a parsed diff has files")
		}
		for _, file := range d.Files {
			if !ValidPath(file.Path) || d.File(file.Path) != file {
				t.Fatalf("bad key %q", file.Path)
			}
			for _, h := range file.Hunks {
				for i := range h.Lines {
					l := &h.Lines[i]
					for _, side := range []Side{SideOld, SideNew} {
						if n := l.On(side); n > 0 && file.Row(side, n) != l {
							t.Fatalf("index disagrees for %s %d", side, n)
						}
					}
				}
			}
		}
	})
}

func FuzzDecodeAppendRequest(f *testing.F) {
	f.Add([]byte(`{"version":1,"expectedSeq":0,"event":{"v":1,"type":"comment.added","id":"AAAAAAAAAAAAAAAAAAAAA1","commentId":"CCCCCCCCCCCCCCCCCCCCC1","stopId":"docs","target":{"kind":"line","path":"a","side":"new","start":1,"end":2},"body":"x"}}`))
	f.Add([]byte(`{"version":1,"expectedSeq":3,"event":{"v":1,"type":"verdict.set","id":"AAAAAAAAAAAAAAAAAAAAA1","stopId":"docs","verdict":null,"name":"😀"}}`))
	f.Fuzz(func(t *testing.T, data []byte) {
		r, err := DecodeAppendRequest(data)
		if err != nil {
			return
		}
		// A decoded event re-reads to the same canonical bytes.
		v, err := parseJSON(r.Event.Canonical(), JSONDepth)
		if err != nil {
			t.Fatal(err)
		}
		again, err := DecodeRequestEvent(v)
		if err != nil || string(again.Canonical()) != string(r.Event.Canonical()) {
			t.Fatalf("not canonical: %v\n%s\n%s", err, r.Event.Canonical(), again.Canonical())
		}
	})
}

func FuzzParseGuide(f *testing.F) {
	f.Add(readFixture(f, "tiny-guide.json"))
	f.Add([]byte(`{"a":[[[{"b":"\u0000"}]]]}`))
	f.Fuzz(func(t *testing.T, data []byte) {
		ParseGuide(data)
		DecodeCommitted(data)
	})
}
