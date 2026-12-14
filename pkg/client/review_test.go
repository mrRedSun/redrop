package client

import (
	"strings"
	"testing"

	"github.com/mrRedSun/redrop/internal/review"
)

func TestReviewCursor(t *testing.T) {
	c, err := ParseReviewCursor("k2j4m7qx7d4abcde:2:17")
	if err != nil || c != (ReviewCursor{ID: "k2j4m7qx7d4abcde", Version: 2, Seq: 17}) || c.String() != "k2j4m7qx7d4abcde:2:17" {
		t.Fatalf("%+v %v", c, err)
	}
	for _, bad := range []string{"", "a:1", "a:0:1", "a:1:-1", "a:01:1", "a:1:+1", ":1:1", "a:1:1:1", "a:x:1"} {
		if _, err := ParseReviewCursor(bad); err == nil {
			t.Errorf("accepted %q", bad)
		}
	}
}

func TestSecretPathsOnBothSides(t *testing.T) {
	diff := strings.Join([]string{
		"diff --git a/config/.env b/config/settings.env", "similarity index 100%", "rename from config/.env", "rename to config/settings.env",
		"diff --git a/.ssh/known_hosts b/.ssh/known_hosts", "old mode 100644", "new mode 100600",
		"diff --git a/app.go b/app.go", "old mode 100644", "new mode 100755", "",
	}, "\n")
	d, err := review.ParseDiff([]byte(diff))
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(SecretPaths(d), ","); got != "config/.env,.ssh/known_hosts" {
		t.Fatalf("secret paths %q", got)
	}
}
