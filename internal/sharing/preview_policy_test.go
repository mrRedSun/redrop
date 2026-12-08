package sharing

import (
	"reflect"
	"testing"
	"time"
)

func TestSharePreviewPolicyThresholds(t *testing.T) {
	// Literal values intentionally pin every frontend threshold to the design.
	want := SharePreviewPolicy{
		SSR: PreviewLimits{131072, 2000}, Enhanced: PreviewLimits{8388608, 20000},
		LinesPerAction: 2000, DirectoryEntries: 200, DirectoryRequests: 2,
		HighlightBytes: 262144, HighlightLineBytes: 16384, HighlightTokenSpans: 100000, HighlightDeadline: 200 * time.Millisecond,
		MarkdownBytes: 524288, MarkdownOutputNodes: 50000, MarkdownDeadline: 500 * time.Millisecond,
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
