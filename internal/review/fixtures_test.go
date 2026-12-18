package review

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
)

// The shared fixtures (testdata/cases.json) are run here and by
// web/review/contract/fixtures.test.ts, so the Go server, the CLI and the
// page agree on what a valid guide is.

type fixtureCase struct {
	Name        string      `json:"name"`
	OK          bool        `json:"ok"`
	File        string      `json:"file"`
	Code        string      `json:"code"`
	Guide       []fixtureOp `json:"guide"`
	GuideText   *string     `json:"guideText"`
	GuideSuffix string      `json:"guideSuffix"`
	GuideStops  int         `json:"guideStops"`
	Diff        [][2]string `json:"diff"`
	DiffText    *string     `json:"diffText"`
	DiffHex     bool        `json:"diffHex"`
	DiffPrefix  string      `json:"diffPrefix"`
	DiffSuffix  string      `json:"diffSuffix"`
	KeepSHA     bool        `json:"keepSha"`
	Warnings    []string    `json:"warnings"`
	Stops       int         `json:"stops"`
	Files       int         `json:"files"`
	Additions   int         `json:"additions"`
	Deletions   int         `json:"deletions"`
}

type fixtureOp struct {
	Op    string `json:"op"`
	Path  []any  `json:"path"`
	Value any    `json:"value"`
}

func readFixture(t testing.TB, name string) []byte {
	t.Helper()
	b, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func loadCases(t testing.TB) []fixtureCase {
	var doc struct {
		Cases []fixtureCase `json:"cases"`
	}
	if err := json.Unmarshal(readFixture(t, "cases.json"), &doc); err != nil {
		t.Fatal(err)
	}
	return doc.Cases
}

// build applies a case to the tiny guide and diff.
func (c fixtureCase) build(t testing.TB) (guide, diff []byte) {
	d := string(readFixture(t, "tiny.diff"))
	for _, r := range c.Diff {
		if !strings.Contains(d, r[0]) {
			t.Fatalf("%s: diff has no %q", c.Name, r[0])
		}
		d = strings.Replace(d, r[0], r[1], 1)
	}
	if c.DiffText != nil {
		d = *c.DiffText
		if c.DiffHex {
			b, err := hex.DecodeString(d)
			if err != nil {
				t.Fatal(err)
			}
			d = string(b)
		}
	}
	d = c.DiffPrefix + d + c.DiffSuffix
	if c.GuideText != nil {
		return []byte(*c.GuideText), []byte(d)
	}
	var g map[string]any
	if err := json.Unmarshal(readFixture(t, "tiny-guide.json"), &g); err != nil {
		t.Fatal(err)
	}
	for _, op := range c.Guide {
		applyOp(t, g, op)
	}
	if c.GuideStops > 0 {
		stops := g["stops"].([]any)
		last := stops[len(stops)-1].(map[string]any)
		for i := len(stops); i < c.GuideStops; i++ {
			stop := map[string]any{}
			for k, v := range last {
				stop[k] = v
			}
			stop["id"] = fmt.Sprintf("extra-%d", i)
			stop["questions"] = []any{}
			stops = append(stops, stop)
		}
		g["stops"] = stops
	}
	if !c.KeepSHA {
		sum := sha256.Sum256([]byte(d))
		g["diffSha256"] = hex.EncodeToString(sum[:])
	}
	b, err := json.Marshal(g)
	if err != nil {
		t.Fatal(err)
	}
	return append(b, c.GuideSuffix...), []byte(d)
}

func applyOp(t testing.TB, root map[string]any, op fixtureOp) {
	var parent any = root
	for _, key := range op.Path[:len(op.Path)-1] {
		switch p := parent.(type) {
		case map[string]any:
			parent = p[key.(string)]
		case []any:
			parent = p[int(key.(float64))]
		}
	}
	last := op.Path[len(op.Path)-1]
	switch p := parent.(type) {
	case map[string]any:
		if op.Op == "remove" {
			delete(p, last.(string))
		} else {
			p[last.(string)] = op.Value
		}
	case []any:
		p[int(last.(float64))] = op.Value
	default:
		t.Fatalf("bad op path %v", op.Path)
	}
}

func TestSharedFixtures(t *testing.T) {
	for _, c := range loadCases(t) {
		t.Run(c.Name, func(t *testing.T) {
			g, d := c.build(t)
			checked, err := Check(g, d)
			if c.OK {
				if err != nil {
					t.Fatalf("want ok, got %v", err)
				}
				var warns []string
				for _, w := range checked.Warnings {
					warns = append(warns, w.Code)
				}
				if strings.Join(warns, ",") != strings.Join(c.Warnings, ",") {
					t.Errorf("warnings %v, want %v", warns, c.Warnings)
				}
				if c.Stops > 0 && (len(checked.Guide.Stops) != c.Stops || len(checked.Diff.Files) != c.Files ||
					checked.Diff.Additions != c.Additions || checked.Diff.Deletions != c.Deletions) {
					t.Errorf("stops %d files %d +%d -%d", len(checked.Guide.Stops), len(checked.Diff.Files), checked.Diff.Additions, checked.Diff.Deletions)
				}
				return
			}
			e, ok := err.(*Error)
			if !ok || len(e.Problems) == 0 {
				t.Fatalf("want a refusal, got %v", err)
			}
			if p := e.Problems[0]; p.File != c.File || p.Code != c.Code {
				t.Fatalf("first problem %+v, want %s %s (all: %v)", p, c.File, c.Code, e.Problems)
			}
		})
	}
}

// The sample guide of the demo is a real guide for PR #68: it must check
// with every anchor, against the exact diff of 31ab7be..213b02c.
func TestSampleGuide(t *testing.T) {
	g, err := os.ReadFile("../../web/packages/review/demo/public/guide.json")
	if err != nil {
		t.Fatal(err)
	}
	d, err := os.ReadFile("../../web/packages/review/demo/public/change.diff")
	if err != nil {
		t.Fatal(err)
	}
	c, err := Check(g, d)
	if err != nil {
		t.Fatal(err)
	}
	if len(c.Diff.Files) != 43 || c.Diff.Additions != 1418 || c.Diff.Deletions != 144 || len(c.Guide.Stops) != 5 {
		t.Fatalf("files %d +%d -%d stops %d", len(c.Diff.Files), c.Diff.Additions, c.Diff.Deletions, len(c.Guide.Stops))
	}
	if c.Guide.Base.SHA != "31ab7be4467c617b17a99ec22f609df82c00c651" || c.Guide.Head.SHA != "213b02c90dcfc2a96b1b8b5b78b898e03dd6d166" {
		t.Fatalf("refs %+v %+v", c.Guide.Base, c.Guide.Head)
	}
	if len(c.Warnings) != 0 {
		t.Fatalf("warnings %v", c.Warnings)
	}
}
