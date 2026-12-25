package mail

import (
	"bytes"
	"embed"
	"fmt"
	"html/template"
	"net/url"
	"strings"
	"time"

	"github.com/mrRedSun/redrop/internal/domain"
)

// Templates for the messages redrop sends. The HTML bodies live in
// templates/*.html: they are authored as React Email components in
// web/emails/ (shadcn-style design, inline styles only, no images, remote
// fonts, stylesheets or tracking) and exported with
// `npm run gen:emails` in web/ — the export step writes the Go
// html/template actions into the static HTML. Go builds and tests never
// need Node: the exported files are committed.
//
// html/template contextual escaping replaces the manual esc() the string
// builders used. That does not make a javascript: URL safe, so links still
// go through validLink before any template runs.

//go:embed templates/invite.html templates/alert.html templates/test.html
var templateFS embed.FS

// templates is the parsed set. It is built once at init; a parse failure
// is a programming error that must stop the process, not degrade mail to
// plain text.
var templates = map[string]*template.Template{}

func init() {
	for _, name := range []string{"invite", "alert", "test"} {
		src, err := templateFS.ReadFile("templates/" + name + ".html")
		if err != nil {
			panic("mail: reading embedded template: " + err.Error())
		}
		t, err := template.New(name).Parse(string(src))
		if err != nil {
			panic("mail: parsing embedded template: " + err.Error())
		}
		templates[name] = t
	}
}

// render executes one template. Errors are impossible in practice: every
// field is pre-rendered to a string and the template set parsed at init.
func render(name string, data any) (string, error) {
	var b bytes.Buffer
	if err := templates[name].Execute(&b, data); err != nil {
		return "", fmt.Errorf("rendering %s template: %w", name, err)
	}
	return b.String(), nil
}

// InviteEmail is the message sent for an invite. The link is the one-time
// URL; the note and inviter are admin-supplied but still escaped by the
// template.
type InviteEmail struct {
	Link    string
	Note    string
	Inviter string
	Expires time.Time
	Role    string
}

// inviteEmailData carries the pre-rendered strings the template shows.
// humanTime and humanDuration keep the wording of the plain-text part.
type inviteEmailData struct {
	Link    string
	Note    string
	Inviter string
	Expires string
	Admin   bool
}

// Render returns the two bodies of the invite email.
func (e InviteEmail) Render() (Message, error) {
	if !validLink(e.Link) {
		return Message{}, fmt.Errorf("invite link must be an absolute HTTP(S) URL")
	}
	subject := "You are invited to redrop"
	if e.Role == "admin" {
		subject = "You are invited to redrop as an administrator"
	}
	note := strings.TrimSpace(e.Note)
	text := strings.Join(nonEmpty(
		"Someone has invited you to redrop, a self-hosted artifact sharing server.",
		inviterLine(e.Inviter, note),
		"",
		"Open this one-time link to create your account:",
		e.Link,
		"",
		"The link expires "+humanTime(e.Expires)+". It can only be used once.",
		"If you were not expecting this, ignore this message.",
	), "\n")
	htmlBody, err := render("invite", inviteEmailData{
		Link:    e.Link,
		Note:    note,
		Inviter: e.Inviter,
		Expires: humanTime(e.Expires),
		Admin:   e.Role == "admin",
	})
	if err != nil {
		return Message{}, err
	}
	return Message{Subject: subject, Text: text, HTML: htmlBody}, nil
}

func inviterLine(inviter, note string) string {
	parts := []string{}
	if inviter != "" {
		parts = append(parts, "Invited by "+inviter+".")
	}
	if note != "" {
		parts = append(parts, "Note: "+note)
	}
	return strings.Join(parts, " ")
}

// ReportAlert is one line of a batched report alert.
type ReportAlert struct {
	ID       string
	Category domain.ReportCategory
	Source   domain.ReportSource
	Created  time.Time
}

// AlertEmail is the digest message to one operator address. It lists the
// reports filed since the last one was sent, without any report text: no
// details, no contact, no URL, no artifact content (DESIGN.md "Abuse
// handling"). The queue link goes to the moderation queue.
type AlertEmail struct {
	QueueURL string
	Reports  []ReportAlert
	Interval time.Duration
}

// reportAlertData is one row of the digest list. Source is already the
// reader-facing wording, so the template only escapes it.
type reportAlertData struct {
	ID       string
	Category string
	Source   string
	Created  string
}

// alertEmailData carries the digest fields the template shows.
type alertEmailData struct {
	QueueURL string
	Reports  []reportAlertData
	Count    int
	Plural   bool
	Interval string
}

// Render returns the digest bodies.
func (e AlertEmail) Render() (Message, error) {
	if !validLink(e.QueueURL) {
		return Message{}, fmt.Errorf("moderation queue link must be an absolute HTTP(S) URL")
	}
	n := len(e.Reports)
	if n == 0 {
		return Message{}, fmt.Errorf("an alert with no reports")
	}
	pluralS := "s"
	if n == 1 {
		pluralS = ""
	}
	subject := fmt.Sprintf("redrop: %d new abuse report%s", n, pluralS)
	var lines []string
	rows := make([]reportAlertData, 0, n)
	for _, r := range e.Reports {
		lines = append(lines, "  - "+describeReport(r))
		rows = append(rows, reportAlertData{ID: r.ID, Category: string(r.Category), Source: reportSource(r), Created: r.Created.UTC().Format("2006-01-02 15:04")})
	}
	text := strings.Join(nonEmpty(
		fmt.Sprintf("%d new report%s since the last alert:", n, pluralS),
		strings.Join(lines, "\n"),
		"",
		"Open the moderation queue:",
		e.QueueURL,
		"",
		"At most one alert per "+humanDuration(e.Interval)+".",
	), "\n")
	htmlBody, err := render("alert", alertEmailData{
		QueueURL: e.QueueURL,
		Reports:  rows,
		Count:    n,
		Plural:   n != 1,
		Interval: humanDuration(e.Interval),
	})
	if err != nil {
		return Message{}, err
	}
	return Message{Subject: subject, Text: text, HTML: htmlBody}, nil
}

// TestEmail is the mail-test command's message.
func TestEmail(serverName string) Message {
	text := strings.Join(nonEmpty(
		"This is a test message from redrop.",
		"If you can read this, outbound mail works on server "+serverName+".",
	), "\n")
	htmlBody, err := render("test", map[string]string{"ServerName": serverName})
	if err != nil {
		// The template parses at init and holds one action; a failure here
		// cannot happen. Fall back to the text-only message rather than
		// dropping the test.
		return Message{Subject: "redrop mail test", Text: text}
	}
	return Message{Subject: "redrop mail test", Text: text, HTML: htmlBody}
}

// describeReport is the one line about a report: never its text.
func describeReport(r ReportAlert) string {
	return fmt.Sprintf("%s, %s, filed %s UTC (report %s)", r.Category, reportSource(r), r.Created.UTC().Format("2006-01-02 15:04"), r.ID)
}

// reportSource is the reader-facing name of a report's origin.
func reportSource(r ReportAlert) string {
	if r.Source == domain.ReportSystem {
		return "upload flag"
	}
	return "visitor report"
}

func validLink(link string) bool {
	if strings.ContainsAny(link, "\r\n\x00") {
		return false
	}
	u, err := url.Parse(link)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Hostname() != "" && u.User == nil
}

// humanTime renders an expiry for a reader.
func humanTime(t time.Time) string {
	if t.IsZero() {
		return "when it expires"
	}
	return t.UTC().Format("on 2 January 2006 at 15:04 UTC")
}

func humanDuration(d time.Duration) string {
	if d >= time.Hour && d%time.Hour == 0 {
		return fmt.Sprintf("%d hours", int(d.Hours()))
	}
	if d >= time.Minute {
		return fmt.Sprintf("%d minutes", int(d.Minutes()))
	}
	return d.String()
}

func nonEmpty(parts ...string) []string {
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if p != "" {
			out = append(out, p)
		}
	}
	return out
}
