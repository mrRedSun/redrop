package main

import (
	"crypto/rand"
	"fmt"
	"io"
	"math/big"
	"os"
	"strings"

	"github.com/spf13/cobra"
	"github.com/spf13/pflag"

	"github.com/mrRedSun/redrop/internal/client"
)

func generatePassword() string {
	const alphabet = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789"
	var b strings.Builder
	for i := 0; i < 20; i++ {
		if i > 0 && i%5 == 0 {
			b.WriteByte('-')
		}
		n, _ := rand.Int(rand.Reader, big.NewInt(int64(len(alphabet))))
		b.WriteByte(alphabet[n.Int64()])
	}
	return b.String()
}

func readSecretFile(p string) (string, error) {
	var b []byte
	var err error
	if p == "-" {
		b, err = io.ReadAll(io.LimitReader(os.Stdin, 4096))
	} else {
		b, err = os.ReadFile(p)
	}
	if err != nil {
		return "", err
	}
	return strings.TrimRight(string(b), "\r\n"), nil
}

type contentFlags struct {
	as, name, entry, note string
	render                string
	spa, includeSecrets   bool
}

func (f *contentFlags) register(cmd *cobra.Command) {
	cmd.Flags().StringVar(&f.as, "as", "", "force the kind: html (render the page), file (viewer + download), bundle (folder/static site)")
	cmd.Flags().StringVar(&f.name, "name", "", "file name to use (required when PATH is - for stdin; not valid with watch)")
	cmd.Flags().StringVar(&f.render, "render", "auto", "render mode: auto (.md files unless --as is set), markdown, or none (raw)")
	cmd.Flags().StringVar(&f.entry, "entry", "", "bundle start page (default index.html; without one a file listing is shown), or Markdown source with --render markdown")
	cmd.Flags().BoolVar(&f.includeSecrets, "include-secrets", false, "include conventional secret paths in folder uploads (see redrop guide)")
	cmd.Flags().BoolVar(&f.spa, "spa", false, "bundle is a single-page app: unknown extension-less paths serve the entry page")
	cmd.Flags().StringVar(&f.note, "note", "", "note stored with this version; viewers see it in the info panel's version list")
}

// viewerFlags are the viewer settings: --info / --no-info (the info button,
// and the viewer frame for HTML), --old-versions / --no-old-versions,
// --feedback / --no-feedback and --browse-files / --no-browse-files.
type viewerFlags struct {
	info, noInfo, old, noOld, fb, noFb, browse, noBrowse bool
	spa, noSPA                                           bool // set only: see registerSPA
}

func (f *viewerFlags) register(cmd *cobra.Command) {
	fl := cmd.Flags()
	fl.BoolVar(&f.info, "info", false, "show the info button (expiry, versions, size); HTML opens in redrop's viewer frame")
	fl.BoolVar(&f.noInfo, "no-info", false, "hide the info button; HTML is served directly, without the viewer frame")
	fl.BoolVar(&f.old, "old-versions", false, "let viewers open older versions from the info panel")
	fl.BoolVar(&f.noOld, "no-old-versions", false, "viewers see the version list only (the default)")
	fl.BoolVar(&f.fb, "feedback", false, "let viewers leave comments from the info panel (read them with redrop feedback)")
	fl.BoolVar(&f.noFb, "no-feedback", false, "close comments (the default); existing comments are kept")
	fl.BoolVar(&f.browse, "browse-files", false, browseFilesHelp)
	fl.BoolVar(&f.noBrowse, "no-browse-files", false, "keep a site's files unlisted (the default): only paths its pages link to can be found")
}

// browseFilesHelp explains what --browse-files opens, and what is open anyway.
const browseFilesHelp = `let viewers browse every file of a site (a bundle with an index.html or --entry page),
in every version, through "Browse files" (file names, source views and the raw bytes).
Single files and folders without a start page always list their files.
Not available with --e2e`

// viewerSettings are the viewer settings a command changes; nil keeps the
// current setting, or for a new share uses the default.
type viewerSettings struct{ Info, OldVersions, Feedback, BrowseFiles, SPA *bool }

// registerSPA adds --spa / --no-spa, which only set offers: share and update
// take --spa from contentFlags, as part of the content they upload.
func (f *viewerFlags) registerSPA(cmd *cobra.Command) {
	cmd.Flags().BoolVar(&f.spa, "spa", false, "enable single-page-app fallback")
	cmd.Flags().BoolVar(&f.noSPA, "no-spa", false, "disable single-page-app fallback")
}

func (f *viewerFlags) values() (viewerSettings, error) {
	var v viewerSettings
	var err error
	for _, p := range []struct {
		dst       **bool
		on, off   bool
		onN, offN string
	}{
		{&v.Info, f.info, f.noInfo, "--info", "--no-info"},
		{&v.OldVersions, f.old, f.noOld, "--old-versions", "--no-old-versions"},
		{&v.Feedback, f.fb, f.noFb, "--feedback", "--no-feedback"},
		{&v.BrowseFiles, f.browse, f.noBrowse, "--browse-files", "--no-browse-files"},
		{&v.SPA, f.spa, f.noSPA, "--spa", "--no-spa"},
	} {
		if *p.dst, err = pair(p.on, p.off, p.onN, p.offN); err != nil {
			return viewerSettings{}, err
		}
	}
	return v, nil
}

// versionOptions are the settings saved before a new version is published.
func (v viewerSettings) versionOptions() client.VersionOptions {
	return client.VersionOptions{InfoButton: v.Info, OldVersions: v.OldVersions, Feedback: v.Feedback, BrowseFiles: v.BrowseFiles}
}

// isOn reports whether an optional setting was turned on.
func isOn(b *bool) bool { return b != nil && *b }

func pair(on, off bool, onName, offName string) (*bool, error) {
	if on && off {
		return nil, withCode(exitUsage, "%s conflicts with %s", onName, offName)
	}
	if !on && !off {
		return nil, nil
	}
	return &on, nil
}

func (f *contentFlags) source(arg string) (*client.Source, error) {
	mode, err := client.ParseRenderMode(f.render)
	if err != nil {
		return nil, mapErr(err)
	}
	src := &client.Source{Kind: f.as, Render: mode, Name: f.name, Entry: f.entry, SPA: f.spa, Note: f.note, IncludeSecrets: f.includeSecrets, OnSkipped: reportSkippedFiles, Warn: func(warning string) {
		fmt.Fprintln(os.Stderr, "warning: "+warning)
	}}
	if arg == "-" {
		if f.name == "" {
			return nil, withCode(exitUsage, "--name is required when reading from stdin (e.g. --name report.html)")
		}
		if isTTY(os.Stdin) {
			return nil, withCode(exitUsage, "stdin is a terminal; pipe content in, e.g. `cat report.html | redrop share - --name report.html`")
		}
		src.Reader = os.Stdin
	} else {
		src.Path = arg
	}
	return src, nil
}

func reportSkippedFiles(n int) {
	fmt.Fprintf(os.Stderr, "redrop: skipped %d file%s from folder upload\n", n, plural(n))
}

// accessCaps is the part of the access flags a command offers.
type accessCaps struct {
	Password   bool // --password (visible in process lists)
	NoPassword bool // --no-password: remove the password
	Once       bool // --once
	MaxViews   bool // --max-views
	// RefuseViewLimit registers --once and --max-views hidden and rejects
	// them with this reason (a tunnel has no view limit).
	RefuseViewLimit string
	// Help overrides the default flag descriptions.
	Help accessHelp
}

// accessHelp are the flag descriptions that differ between commands.
type accessHelp struct{ TTL, Password, PasswordFile, Generate, MaxViews, Once string }

func (h accessHelp) or(def accessHelp) accessHelp {
	pick := func(v, d string) string {
		if v != "" {
			return v
		}
		return d
	}
	return accessHelp{pick(h.TTL, def.TTL), pick(h.Password, def.Password), pick(h.PasswordFile, def.PasswordFile),
		pick(h.Generate, def.Generate), pick(h.MaxViews, def.MaxViews), pick(h.Once, def.Once)}
}

var defaultAccessHelp = accessHelp{
	TTL:          "lifetime such as 30m, 12h, 7d, 2w, or never (default: server default, usually 7d)",
	Password:     "require this password (visible in process lists; prefer --password-file or --password-generate)",
	PasswordFile: "read the password from FILE (- for stdin)",
	Generate:     "generate a strong password and print it with the link",
	MaxViews:     "stop working after N opens (0 = unlimited)",
	Once:         "one-time link (same as --max-views 1)",
}

// accessFlags are the access settings of a link: lifetime, password and view
// limit. share, set, review publish and tunnel all register them from here
// and check them with Resolve, so they accept and refuse the same things.
type accessFlags struct {
	caps         accessCaps
	flags        *pflag.FlagSet
	ttl          string
	password     string
	passwordFile string
	generate     bool
	noPassword   bool
	once         bool
	maxViews     int
}

func newAccessFlags(caps accessCaps) *accessFlags { return &accessFlags{caps: caps} }

func (f *accessFlags) register(cmd *cobra.Command) {
	fl := cmd.Flags()
	f.flags = fl
	h := f.caps.Help.or(defaultAccessHelp)
	fl.StringVar(&f.ttl, "ttl", "", h.TTL)
	if f.caps.Password {
		fl.StringVarP(&f.password, "password", "p", "", h.Password)
	}
	fl.StringVar(&f.passwordFile, "password-file", "", h.PasswordFile)
	fl.BoolVarP(&f.generate, "password-generate", "g", false, h.Generate)
	if f.caps.NoPassword {
		fl.BoolVar(&f.noPassword, "no-password", false, "remove the password")
	}
	if f.caps.Once || f.caps.RefuseViewLimit != "" {
		fl.BoolVar(&f.once, "once", false, h.Once)
	}
	if f.caps.MaxViews || f.caps.RefuseViewLimit != "" {
		fl.IntVar(&f.maxViews, "max-views", 0, h.MaxViews)
	}
	if f.caps.RefuseViewLimit != "" {
		// Accepted only to explain why they don't apply.
		fl.Lookup("once").Usage, fl.Lookup("max-views").Usage = "not for tunnels", "not for tunnels"
		fl.MarkHidden("once")
		fl.MarkHidden("max-views")
	}
}

// changed reports whether any access flag was given.
func (f *accessFlags) changed() bool {
	for _, n := range []string{"ttl", "password", "password-file", "password-generate", "no-password", "once", "max-views"} {
		if fl := f.flags.Lookup(n); fl != nil && fl.Changed {
			return true
		}
	}
	return false
}

// accessSettings are the access flags, checked. A nil pointer is a setting
// that was not given.
type accessSettings struct {
	TTL      *string
	MaxViews *int
	// Password is the new password; for NoPassword it points at "", the
	// request that removes it.
	Password *string
	// Generated is the password redrop generated, to print with the link.
	Generated string
}

// noPasswordHint ends the empty --password refusal on commands that have
// --no-password.
const noPasswordHint = "; use --no-password to remove a password"

// Resolve checks the access flags and returns their settings, reading a
// password file and generating a password if asked. Every command refuses
// the same combinations: more than one password source, an empty password or
// password file, --once with --max-views, and stdin as both the content and
// the password (stdinContent says the command reads its content from stdin).
func (f *accessFlags) Resolve(stdinContent bool) (accessSettings, error) {
	var s accessSettings
	changed := func(name string) bool { fl := f.flags.Lookup(name); return fl != nil && fl.Changed }
	if changed("ttl") {
		s.TTL = &f.ttl
	}
	if reason := f.caps.RefuseViewLimit; reason != "" && (f.once || changed("max-views")) {
		return s, withCode(exitUsage, "%s", reason)
	}
	if f.once && changed("max-views") {
		return s, withCode(exitUsage, "use --once or --max-views, not both")
	}
	if f.once {
		one := 1
		s.MaxViews = &one
	} else if changed("max-views") {
		s.MaxViews = &f.maxViews
	}

	var sources, names []string
	for _, p := range []struct {
		name string
		set  bool
	}{{"password", changed("password")}, {"password-file", changed("password-file")}, {"password-generate", f.generate}, {"no-password", f.noPassword}} {
		if f.flags.Lookup(p.name) == nil {
			continue
		}
		names = append(names, "--"+p.name)
		if p.set {
			sources = append(sources, p.name)
		}
	}
	if len(sources) > 1 {
		return s, withCode(exitUsage, "use only one of %s", strings.Join(names, ", "))
	}
	switch {
	case changed("password"):
		if f.password == "" {
			hint := ""
			if f.flags.Lookup("no-password") != nil {
				hint = noPasswordHint
			}
			return s, withCode(exitUsage, "--password is empty%s", hint)
		}
		s.Password = &f.password
	case changed("password-file"):
		if f.passwordFile == "-" && stdinContent {
			return s, withCode(exitUsage, "stdin cannot provide both content and password")
		}
		pw, err := readSecretFile(f.passwordFile)
		if err != nil {
			return s, withCode(exitUsage, "read password: %v", err)
		}
		if pw == "" {
			return s, withCode(exitUsage, "password file is empty")
		}
		s.Password = &pw
	case f.generate:
		pw := generatePassword()
		s.Password, s.Generated = &pw, pw
	case f.noPassword:
		empty := ""
		s.Password = &empty
	}
	return s, nil
}

// deref is the value p points at, or the zero value for nil.
func deref[T any](p *T) T {
	var zero T
	if p == nil {
		return zero
	}
	return *p
}
