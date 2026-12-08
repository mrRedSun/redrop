package mail

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Snapshots pin complete output, including light inline styles, optional dark
// CSS and contextual escaping. UPDATE_MAIL_SNAPSHOTS=1 is an explicit review step.
func TestEmailSnapshots(t *testing.T) {
	at := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	invite, err := (InviteEmail{Link: "https://redrop.example.com/invite/fixture?a=1&b=2", Inviter: "Fixture <inviter>", Note: "Welcome <script>alert(1)</script> & friends", Expires: at, Role: "admin"}).Render()
	if err != nil {
		t.Fatal(err)
	}
	plain, err := (InviteEmail{Link: "https://redrop.example.com/invite/fixture", Expires: at}).Render()
	if err != nil {
		t.Fatal(err)
	}
	alert, err := (AlertEmail{QueueURL: "https://redrop.example.com/admin/reports", Reports: []ReportAlert{{ID: "fixture-1", Category: "spam", Source: "visitor", Created: at}, {ID: "fixture-2", Category: "malware", Source: "system", Created: at}}, Interval: 10 * time.Minute}).Render()
	if err != nil {
		t.Fatal(err)
	}
	for name, msg := range map[string]Message{"invite": invite, "invite-plain": plain, "alert": alert, "test": TestEmail("Fixture <server>")} {
		t.Run(name, func(t *testing.T) {
			if strings.Contains(msg.HTML, "var(--") || !strings.Contains(msg.HTML, "prefers-color-scheme: dark") || !strings.Contains(msg.HTML, "background-color:") {
				t.Fatal("mail needs inline literal fallback and optional dark-mode CSS")
			}
			data, err := json.MarshalIndent(struct{ Subject, Text, HTML string }{msg.Subject, msg.Text, msg.HTML}, "", "  ")
			if err != nil {
				t.Fatal(err)
			}
			data = append(data, '\n')
			file := filepath.Join("testdata", name+".json")
			if os.Getenv("UPDATE_MAIL_SNAPSHOTS") == "1" {
				if err := os.MkdirAll("testdata", 0755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(file, data, 0644); err != nil {
					t.Fatal(err)
				}
			}
			want, err := os.ReadFile(file)
			if err != nil {
				t.Fatal(err)
			}
			if string(data) != string(want) {
				t.Fatalf("email snapshot changed: %s; review and run UPDATE_MAIL_SNAPSHOTS=1 go test ./internal/mail -run TestEmailSnapshots", file)
			}
		})
	}
}
