package humanize

import (
	"encoding/json"
	"math"
	"os"
	"testing"
)

// The golden cases are shared with the dashboard's formatBytes, so the server
// and the page word every size the same way.
func TestBytesGolden(t *testing.T) {
	raw, err := os.ReadFile("../../web/packages/design/specs/byte-format.json")
	if err != nil {
		t.Fatal(err)
	}
	var golden struct {
		Cases []struct {
			Bytes int64  `json:"bytes"`
			Text  string `json:"text"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(raw, &golden); err != nil {
		t.Fatal(err)
	}
	if len(golden.Cases) < 20 {
		t.Fatalf("only %d golden cases", len(golden.Cases))
	}
	for _, c := range golden.Cases {
		if got := Bytes(c.Bytes); got != c.Text {
			t.Errorf("Bytes(%d) = %q, want %q", c.Bytes, got, c.Text)
		}
	}
}

// The largest count still reads in exabytes, with no overflow.
func TestBytesLimits(t *testing.T) {
	if got := Bytes(math.MaxInt64); got != "9.2 EB" {
		t.Errorf("Bytes(MaxInt64) = %q", got)
	}
	if got := Bytes(1e18); got != "1.0 EB" {
		t.Errorf("Bytes(1e18) = %q", got)
	}
}
