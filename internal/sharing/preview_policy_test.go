package sharing

import (
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"
)

// TestSharePreviewPolicyMatchesSource reads the single policy source the
// frontend is generated from, so a hand edit of either generated file fails
// here as well as in npm run build.
func TestSharePreviewPolicyMatchesSource(t *testing.T) {
	raw, err := os.ReadFile("../../web/design/preview-policy.json")
	if err != nil {
		t.Fatal(err)
	}
	var source struct {
		Limits map[string]struct {
			Value int64  `json:"value"`
			Unit  string `json:"unit"`
			Go    string `json:"go"`
		} `json:"limits"`
	}
	if err := json.Unmarshal(raw, &source); err != nil {
		t.Fatal(err)
	}
	policy := reflect.ValueOf(DefaultSharePreviewPolicy())
	fields := 0
	for key, limit := range source.Limits {
		field := policy
		for _, name := range strings.Split(limit.Go, ".") {
			field = field.FieldByName(name)
		}
		if !field.IsValid() {
			t.Fatalf("%s names unknown Go field %s", key, limit.Go)
		}
		want := limit.Value
		if limit.Unit == "ms" {
			want = int64(time.Duration(limit.Value) * time.Millisecond)
		}
		if field.Int() != want {
			t.Errorf("%s: Go %s = %d, source %d", key, limit.Go, field.Int(), want)
		}
		fields++
	}
	var count func(reflect.Type) int
	count = func(typ reflect.Type) int {
		n := 0
		for i := 0; i < typ.NumField(); i++ {
			if typ.Field(i).Type.Kind() == reflect.Struct {
				n += count(typ.Field(i).Type)
			} else {
				n++
			}
		}
		return n
	}
	if total := count(policy.Type()); fields != total {
		t.Fatalf("source has %d limits, Go policy has %d fields", fields, total)
	}
}

func TestSharePreviewPolicyThresholds(t *testing.T) {
	// Literal values intentionally pin every frontend threshold to the design.
	want := SharePreviewPolicy{
		SSR: PreviewLimits{131072, 2000}, Enhanced: PreviewLimits{8388608, 20000},
		LinesPerAction: 2000, SelectedLines: 2000, DirectoryEntries: 200, DirectoryRequests: 2,
		HighlightBytes: 262144, HighlightLineBytes: 16384, HighlightTokenSpans: 100000, HighlightDeadline: 200 * time.Millisecond,
		MarkdownBytes: 524288, MarkdownOutputNodes: 50000, MarkdownHTMLPerSource: 8, MarkdownHTMLSlack: 65536, MarkdownDeadline: 500 * time.Millisecond,
		MarkdownImages: 1000, WorkerStart: 5 * time.Second, SourceFetch: 30 * time.Second, PathBytes: 1024,
	}
	got := DefaultSharePreviewPolicy()
	if got != want {
		t.Fatalf("policy = %+v, want %+v", got, want)
	}
	if err := got.Validate(); err != nil {
		t.Fatal(err)
	}
	// Changing any field is not a supported runtime configuration.
	var mutate func(reflect.Value)
	mutate = func(value reflect.Value) {
		for i := 0; i < value.NumField(); i++ {
			field := value.Field(i)
			if field.Kind() == reflect.Struct {
				mutate(field)
				continue
			}
			before := field.Int()
			field.SetInt(before + 1)
			if got.Validate() == nil {
				t.Errorf("altered field %s was accepted", value.Type().Field(i).Name)
			}
			field.SetInt(before)
		}
	}
	mutate(reflect.ValueOf(&got).Elem())
	if (SharePreviewPolicy{}).Validate() == nil {
		t.Fatal("zero policy accepted")
	}
	got.SSR.Bytes = 1
	if DefaultSharePreviewPolicy() != want {
		t.Fatal("caller mutated shared defaults")
	}
}
