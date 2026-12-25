package mail

import (
	"strings"
	"testing"
	"time"

	"github.com/mrRedSun/redrop/internal/domain"
)

// The HTML templates are committed exports of the React Email components in
// web/emails/ (regenerate with `npm run gen:emails` in web/). These tests
// keep the Go side honest: every template parses, renders with sample data,
// escapes hostile input, and still refuses non-HTTP links.

func TestTemplatesParseAtInit(t *testing.T) {
	for _, name := range []string{"invite", "alert", "test"} {
		if templates[name] == nil {
			t.Fatalf("template %q missing from the parsed set", name)
		}
	}
}

func TestInviteEmailRenders(t *testing.T) {
	link := "https://redrop.example.com/invite/amber-otter-quilt-river"
	cases := []struct {
		name    string
		e       InviteEmail
		inviter bool
		note    bool
	}{
		{"plain", InviteEmail{Link: link, Expires: time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)}, false, false},
		{"with inviter and note", InviteEmail{Link: link, Inviter: " Dana ", Note: " Welcome aboard ", Expires: time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)}, true, true},
		{"inviter only", InviteEmail{Link: link, Inviter: "Dana", Expires: time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)}, true, false},
		{"note only", InviteEmail{Link: link, Note: "Hi", Expires: time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)}, false, true},
		{"admin", InviteEmail{Link: link, Role: "admin", Expires: time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)}, false, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			m, err := tc.e.Render()
			if err != nil {
				t.Fatal(err)
			}
			html := m.HTML
			if !strings.Contains(html, `href="`+link+`"`) {
				t.Fatal("invite link missing from the HTML body")
			}
			if !strings.Contains(html, "Someone has invited you to redrop") {
				t.Fatal("invite opening line missing")
			}
			if !strings.Contains(html, "1 December 2026 at 12:00 UTC") {
				t.Fatal("expiry missing from the HTML body")
			}
			if got := strings.Contains(html, "Invited by"); got != tc.inviter {
				t.Fatalf("inviter block present = %v, want %v", got, tc.inviter)
			}
			if tc.inviter && strings.Count(html, "Invited by") != 1 {
				// The inviter line must appear exactly once: above the note,
				// not repeated under the button.
				t.Fatalf("inviter line appears %d times, want exactly 1", strings.Count(html, "Invited by"))
			}
			if got := strings.Contains(html, "Hi\n") || strings.Contains(html, "Welcome aboard\n"); got != tc.note {
				t.Fatalf("note block present = %v, want %v", got, tc.note)
			}
			admin := tc.e.Role == "admin"
			if got := strings.Contains(html, "administrator"); got != admin {
				t.Fatalf("administrator title present = %v, want %v", got, admin)
			}
			// Every variant is a complete document.
			for _, want := range []string{"<!DOCTYPE html", "<body", "redrop", "Create your account"} {
				if !strings.Contains(html, want) {
					t.Fatalf("invite HTML lacks %q", want)
				}
			}
		})
	}
}

func TestAlertEmailRenders(t *testing.T) {
	queue := "https://redrop.example.com/admin/reports"
	report := func(id string, at time.Time) ReportAlert {
		return ReportAlert{ID: id, Category: "spam", Source: "visitor", Created: at}
	}
	at := time.Date(2026, 11, 30, 9, 30, 0, 0, time.UTC)
	for _, tc := range []struct {
		name    string
		reports []ReportAlert
		plural  bool
	}{
		{"one report", []ReportAlert{report("r1", at)}, false},
		{"several reports", []ReportAlert{report("r1", at), report("r2", at.Add(time.Minute)), {ID: "r3", Category: "malware", Source: "system", Created: at.Add(2 * time.Minute)}}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m, err := (AlertEmail{QueueURL: queue, Reports: tc.reports, Interval: 10 * time.Minute}).Render()
			if err != nil {
				t.Fatal(err)
			}
			if !strings.Contains(m.HTML, `href="`+queue+`"`) {
				t.Fatal("moderation queue link missing from the HTML body")
			}
			for _, r := range tc.reports {
				if !strings.Contains(m.HTML, r.ID) {
					t.Fatalf("report %s missing from the HTML body", r.ID)
				}
			}
			if got := strings.Contains(m.HTML, "report"); !got {
				t.Fatal("report wording missing")
			}
			if tc.plural {
				if !strings.Contains(m.HTML, "new reports\n") {
					t.Fatal("plural wording missing")
				}
			} else if !strings.Contains(m.HTML, "new report\n") {
				t.Fatal("singular wording missing")
			}
			if !strings.Contains(m.HTML, "10 minutes") {
				t.Fatal("interval missing from the HTML body")
			}
			if !strings.Contains(m.HTML, "visitor report") && !strings.Contains(m.HTML, "upload flag") {
				t.Fatal("report source wording missing")
			}
		})
	}
	// A system report shows "upload flag", a visitor report does not.
	m, err := (AlertEmail{QueueURL: queue, Reports: []ReportAlert{{ID: "r1", Category: "malware", Source: "system", Created: at}}}).Render()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(m.HTML, "upload flag") || strings.Contains(m.HTML, "visitor report") {
		t.Fatal("system report not described as an upload flag")
	}
}

func TestTestEmailRenders(t *testing.T) {
	m := TestEmail("redrop.example.com")
	if !strings.Contains(m.HTML, "redrop.example.com") {
		t.Fatal("server name missing from the HTML body")
	}
	if !strings.Contains(m.HTML, "This is a test message from redrop") {
		t.Fatal("test line missing from the HTML body")
	}
}

func TestTemplatesEscapeHostileInput(t *testing.T) {
	attack := `"><script>alert('x')</script>&{{.Link}}`
	link := "https://redrop.example.com/invite/one-time?x=1&y=%22"
	invite, err := (InviteEmail{Link: link, Note: attack, Inviter: attack, Role: "admin", Expires: time.Date(2026, 11, 28, 12, 0, 0, 0, time.UTC)}).Render()
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(invite.HTML, "<script>") {
		t.Fatal("invite HTML failed to escape hostile note/inviter")
	}
	if !strings.Contains(invite.HTML, "&#34;") && !strings.Contains(invite.HTML, "&quot;") {
		t.Fatal("invite HTML failed to escape quotes")
	}
	if !strings.Contains(invite.HTML, "?x=1&amp;y=%22") {
		// href context: & becomes &amp; in a URL attribute.
		t.Fatal("invite HTML failed to contextually escape the link")
	}
	// A literal {{.Link}} in hostile input is inert: html/template escapes
	// the braces, so the text renders but never executes.
	if i := strings.Index(invite.HTML, "{{.Link}}"); i >= 0 {
		before := invite.HTML[:i]
		if !strings.HasSuffix(before, "&amp;") {
			t.Fatal("unescaped template action syntax in output")
		}
	}
	alert, err := (AlertEmail{QueueURL: "https://redrop.example.com/admin/reports", Interval: 10 * time.Minute, Reports: []ReportAlert{{ID: attack, Category: domain.ReportCategory(attack), Source: "visitor", Created: time.Now()}}}).Render()
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(alert.HTML, "<script>") {
		t.Fatal("alert HTML failed to escape report metadata")
	}
	if !strings.Contains(alert.HTML, "&#34;") && !strings.Contains(alert.HTML, "&quot;") {
		t.Fatal("alert HTML failed to escape quotes")
	}
	if TestEmail(attack).HTML == "" || strings.Contains(TestEmail(attack).HTML, "<script>") {
		t.Fatal("test email failed to escape server name")
	}
}

func TestTemplatesContainNoRemoteResources(t *testing.T) {
	link := "https://redrop.example.com/invite/x"
	invite, err := (InviteEmail{Link: link, Inviter: "Dana", Note: "hi", Expires: time.Now().Add(24 * time.Hour)}).Render()
	if err != nil {
		t.Fatal(err)
	}
	alert, err := (AlertEmail{QueueURL: "https://redrop.example.com/admin/reports", Interval: time.Hour, Reports: []ReportAlert{{ID: "r1", Category: "spam", Source: "visitor", Created: time.Now()}}}).Render()
	if err != nil {
		t.Fatal(err)
	}
	for name, message := range map[string]Message{
		"invite": invite,
		"alert":  alert,
		"test":   TestEmail("example"),
	} {
		lower := strings.ToLower(message.HTML)
		for _, bad := range []string{"<img", "<script", "stylesheet", "http://fonts", "https://fonts", "background-image", "<iframe", "javascript:"} {
			if strings.Contains(lower, bad) {
				t.Fatalf("%s HTML contains tracking or external resources: %q", name, bad)
			}
		}
		// Only the links the templates put in may appear as hrefs.
		if strings.Contains(lower, "href=\"http") && name == "test" {
			t.Fatal("test email contains a link")
		}
	}
}

func TestTemplatesRefuseNonHTTPLinks(t *testing.T) {
	for _, link := range []string{"", "http-not-a-url", "https:", "https:///path", "//example.com/path", "javascript:alert(1)", "https://user:password@example.com/path", "https://example.com/\r\nsecret"} {
		t.Run(link, func(t *testing.T) {
			if _, err := (InviteEmail{Link: link}).Render(); err == nil {
				t.Fatal("invalid invite link accepted")
			}
			if _, err := (AlertEmail{QueueURL: link, Reports: []ReportAlert{{ID: "report"}}}).Render(); err == nil {
				t.Fatal("invalid moderation link accepted")
			}
		})
	}
	// An alert with no reports is refused before the template runs.
	if _, err := (AlertEmail{QueueURL: "https://redrop.example.com/admin/reports"}).Render(); err == nil {
		t.Fatal("empty alert accepted")
	}
}

func TestAlertEmailEscapesQueueURL(t *testing.T) {
	// A hostile queue URL that is still a valid HTTP URL must come out
	// safely quoted in the href and the visible text.
	q := "https://redrop.example.com/admin/reports?q=%22%3E%3Cscript%3E"
	m, err := (AlertEmail{QueueURL: q, Interval: time.Minute, Reports: []ReportAlert{{ID: "r1", Category: "spam", Source: "visitor", Created: time.Now()}}}).Render()
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(m.HTML, "<script>") {
		t.Fatal("alert HTML failed to escape the queue URL")
	}
}
