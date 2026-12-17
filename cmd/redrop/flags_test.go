package main

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/spf13/cobra"
)

// accessCmd is one of the four commands that take access flags: its command
// line up to the flags, how it reads its content from stdin (if it can), and
// which of the optional flags it offers.
type accessCmd struct {
	base, stdinContent                  []string
	hasOnce, hasPassword, hasNoPassword bool
}

func accessCommands(t *testing.T, dir string) map[string]accessCmd {
	page := writeCLIFile(t, dir, "page.html", "<h1>x</h1>")
	return map[string]accessCmd{
		"share":          {[]string{"share", page}, []string{"share", "-", "--name", "page.html"}, true, true, false},
		"set":            {[]string{"set", "k2j4m9qx7d4abcdefghijklmno"}, nil, false, true, true},
		"review publish": {[]string{"review", "publish", "--guide", reviewGuidePath, "--diff", reviewDiffPath}, nil, true, false, false},
		"tunnel":         {[]string{"tunnel", "3000"}, nil, false, true, false},
	}
}

// The access flags are checked the same way by every command that has them,
// and nothing reaches the server before they are refused.
func TestAccessFlagsRefusalMatrix(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("contacted the server: %s %s", r.Method, r.URL.Path)
	}))
	defer srv.Close()
	dir := t.TempDir()
	empty := writeCLIFile(t, dir, "empty-password", "")
	newline := writeCLIFile(t, dir, "newline-password", "\n")
	filled := writeCLIFile(t, dir, "password", "hunter2\n")
	conn := []string{"--url", srv.URL, "--token", "rdp_test"}

	run := func(t *testing.T, base []string, extra ...string) error {
		t.Helper()
		_, _, err := runOffline(t, append(append(append([]string{}, conn...), base...), extra...)...)
		return err
	}
	cmds := accessCommands(t, dir)

	type refusal struct {
		name  string
		extra func(c string) []string // nil: the case does not apply to command c
		want  string
	}
	for _, rc := range []refusal{
		{"empty password file", func(string) []string { return []string{"--password-file", empty} }, "password file is empty"},
		{"password file of only a newline", func(string) []string { return []string{"--password-file", newline} }, "password file is empty"},
		{"missing password file", func(string) []string { return []string{"--password-file", filepath.Join(dir, "nope")} }, "read password"},
		{"password file and generate", func(string) []string { return []string{"--password-file", filled, "--password-generate"} }, "use only one of --password"},
		{"empty --password", func(c string) []string {
			if !cmds[c].hasPassword {
				return nil
			}
			return []string{"--password", ""}
		}, "--password is empty"},
		{"--password and --password-file", func(c string) []string {
			if !cmds[c].hasPassword {
				return nil
			}
			return []string{"--password", "a", "--password-file", filled}
		}, "use only one of --password"},
		{"--no-password and generate", func(c string) []string {
			if !cmds[c].hasNoPassword {
				return nil
			}
			return []string{"--no-password", "--password-generate"}
		}, "use only one of --password"},
		{"--once and --max-views", func(c string) []string {
			if !cmds[c].hasOnce {
				return nil
			}
			return []string{"--once", "--max-views", "2"}
		}, ""},
		{"--once and --max-views 1", func(c string) []string {
			if !cmds[c].hasOnce {
				return nil
			}
			return []string{"--once", "--max-views", "1"}
		}, ""},
	} {
		t.Run(rc.name, func(t *testing.T) {
			ran := 0
			var messages []string
			for name, c := range cmds {
				extra := rc.extra(name)
				if extra == nil {
					continue
				}
				ran++
				err := run(t, c.base, extra...)
				requireExitCode(t, err, exitUsage)
				if err != nil {
					if rc.want != "" && !strings.Contains(err.Error(), rc.want) {
						t.Errorf("%s: %q lacks %q", name, err, rc.want)
					}
					// Only a command with --no-password suggests it.
					msg, hinted := strings.CutSuffix(err.Error(), noPasswordHint)
					if hinted != c.hasNoPassword && rc.name == "empty --password" {
						t.Errorf("%s: %q: --no-password hint %v, command has the flag %v", name, err, hinted, c.hasNoPassword)
					}
					if name != "tunnel" {
						messages = append(messages, msg)
					}
				}
			}
			if ran == 0 {
				t.Error("no command ran this case")
			}
			// Every command that can be given the case says the same thing
			// (a tunnel has its own reason for a view limit).
			for _, m := range messages {
				if rc.want == "" && !strings.Contains(m, "--once or --max-views, not both") {
					t.Errorf("view limit conflict message %q", m)
				}
				if m != messages[0] && !strings.Contains(m, "use only one of") {
					t.Errorf("messages differ: %q vs %q", m, messages[0])
				}
			}
		})
	}

	t.Run("stdin as content and password", func(t *testing.T) {
		err := run(t, cmds["share"].stdinContent, "--password-file", "-")
		requireExitCode(t, err, exitUsage)
		if !strings.Contains(err.Error(), "stdin cannot provide both content and password") {
			t.Errorf("error = %v", err)
		}
	})

	t.Run("tunnel and view limits", func(t *testing.T) {
		for _, extra := range [][]string{{"--once"}, {"--max-views", "2"}, {"--max-views", "0"}} {
			err := run(t, cmds["tunnel"].base, extra...)
			requireExitCode(t, err, exitUsage)
			if !strings.Contains(err.Error(), "a tunnel can't have a view limit") {
				t.Errorf("%v: %v", extra, err)
			}
		}
	})

	t.Run("review publish with --id takes no link settings", func(t *testing.T) {
		for _, extra := range [][]string{{"--ttl", "1d"}, {"--password-generate"}, {"--password-file", filled}, {"--once"}, {"--max-views", "3"}} {
			err := run(t, []string{"review", "publish", "--guide", reviewGuidePath, "--diff", reviewDiffPath, "--id", "k2j4m9qx7d4abcdefghijklmno", "--if-version", "1"}, extra...)
			requireExitCode(t, err, exitUsage)
			if !strings.Contains(err.Error(), "--id publishes a new round") {
				t.Errorf("%v: %v", extra, err)
			}
		}
	})
}

// The help of a flag common to the commands is the same text, except where a
// command's wording is deliberately its own.
func TestAccessFlagsOffer(t *testing.T) {
	root := newRootCmd()
	find := func(path ...string) *cobra.Command {
		c, _, err := root.Find(path)
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	for _, tc := range []struct {
		cmd  []string
		want []string
		not  []string
	}{
		{[]string{"share"}, []string{"ttl", "password", "password-file", "password-generate", "once", "max-views"}, []string{"no-password"}},
		{[]string{"set"}, []string{"ttl", "password", "password-file", "password-generate", "no-password", "max-views", "spa", "no-spa"}, []string{"once"}},
		{[]string{"review", "publish"}, []string{"ttl", "password-file", "password-generate", "once", "max-views"}, []string{"password", "no-password"}},
		{[]string{"tunnel"}, []string{"ttl", "password", "password-file", "password-generate", "once", "max-views"}, []string{"no-password"}},
	} {
		c := find(tc.cmd...)
		for _, n := range tc.want {
			if c.Flags().Lookup(n) == nil {
				t.Errorf("%s has no --%s", strings.Join(tc.cmd, " "), n)
			}
		}
		for _, n := range tc.not {
			if c.Flags().Lookup(n) != nil {
				t.Errorf("%s offers --%s", strings.Join(tc.cmd, " "), n)
			}
		}
	}
	// A tunnel accepts --once and --max-views only to refuse them.
	for _, n := range []string{"once", "max-views"} {
		if !find("tunnel").Flags().Lookup(n).Hidden {
			t.Errorf("tunnel --%s is not hidden", n)
		}
	}
}

// Resolve's results, with the flags parsed as a command line gives them.
func TestAccessFlagsResolve(t *testing.T) {
	dir := t.TempDir()
	pwFile := writeCLIFile(t, dir, "pw", "s3cret\r\n")
	resolve := func(caps accessCaps, args ...string) (accessSettings, error) {
		cmd := &cobra.Command{}
		af := newAccessFlags(caps)
		af.register(cmd)
		if err := cmd.ParseFlags(args); err != nil {
			t.Fatal(err)
		}
		return af.Resolve(false)
	}
	full := accessCaps{Password: true, NoPassword: true, Once: true, MaxViews: true}

	s, err := resolve(full)
	if err != nil || s.TTL != nil || s.MaxViews != nil || s.Password != nil || s.Generated != "" {
		t.Errorf("no flags: %+v %v", s, err)
	}
	if s, err = resolve(full, "--once"); err != nil || deref(s.MaxViews) != 1 {
		t.Errorf("--once: %+v %v", s, err)
	}
	if s, err = resolve(full, "--max-views", "0"); err != nil || s.MaxViews == nil || *s.MaxViews != 0 {
		t.Errorf("--max-views 0 is a setting (unlimited): %+v %v", s, err)
	}
	if s, err = resolve(full, "--ttl", "2d"); err != nil || deref(s.TTL) != "2d" {
		t.Errorf("--ttl: %+v %v", s, err)
	}
	if s, err = resolve(full, "--password-file", pwFile); err != nil || deref(s.Password) != "s3cret" || s.Generated != "" {
		t.Errorf("--password-file strips the line ending: %+v %v", s, err)
	}
	if s, err = resolve(full, "--password-generate"); err != nil || len(deref(s.Password)) != 23 || s.Generated != deref(s.Password) {
		t.Errorf("--password-generate: %+v %v", s, err)
	}
	if s, err = resolve(full, "--no-password"); err != nil || s.Password == nil || *s.Password != "" {
		t.Errorf("--no-password asks for an empty password: %+v %v", s, err)
	}
	if s, err = resolve(full, "--password", "pw"); err != nil || deref(s.Password) != "pw" {
		t.Errorf("--password: %+v %v", s, err)
	}

	// An empty --password points to --no-password only where that flag exists.
	if _, err = resolve(full, "--password", ""); err == nil || !strings.Contains(err.Error(), "--no-password") {
		t.Errorf("set --password \"\": want a --no-password hint, got %v", err)
	}
	noRemove := accessCaps{Password: true, Once: true, MaxViews: true}
	if _, err = resolve(noRemove, "--password", ""); err == nil || strings.Contains(err.Error(), "no-password") {
		t.Errorf("share --password \"\": want an error without a --no-password hint, got %v", err)
	}
}

// Nothing is shared between two root commands: flags set on one don't show on
// the other, and neither reads a package-level setting.
func TestRootCommandsShareNoState(t *testing.T) {
	a, b := newRootCmd(), newRootCmd()
	if err := a.PersistentFlags().Parse([]string{"--json", "--url", "https://a.example", "--config", "/tmp/a.json"}); err != nil {
		t.Fatal(err)
	}
	for name, want := range map[string]string{"json": "false", "url": "", "config": "", "token": ""} {
		if got := b.PersistentFlags().Lookup(name).Value.String(); got != want {
			t.Errorf("second root: --%s = %q, want %q", name, got, want)
		}
	}
	if got := a.PersistentFlags().Lookup("url").Value.String(); got != "https://a.example" {
		t.Errorf("first root: --url = %q", got)
	}
}
