package main

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/spf13/cobra"

	"github.com/mrRedSun/redrop/internal/agentskill"
)

// skillManager builds the manager for this binary's skill and the
// environment that locates it. None of the skill commands contacts the
// server.
func skillManager() (*agentskill.Manager, agentskill.Env, error) {
	b, err := agentskill.NewBundle(version, guide)
	if err != nil {
		return nil, agentskill.Env{}, err
	}
	env, err := agentskill.EnvFromOS()
	if err != nil {
		return nil, env, err
	}
	return &agentskill.Manager{FS: agentskill.OSFS{}, Bundle: b, Now: time.Now, NoSymlinks: runtime.GOOS == "windows"}, env, nil
}

type skillSelectionFlags struct{ sel agentskill.Selection }

func (f *skillSelectionFlags) register(cmd *cobra.Command) {
	cmd.Flags().StringVar(&f.sel.Scope, "scope", "user", "user (your home directory) or project (the current directory)")
	cmd.Flags().StringVar(&f.sel.Dir, "dir", "", "use exactly this skill directory instead of --scope (no Claude Code link)")
}

func (f *skillSelectionFlags) validate(cmd *cobra.Command) error {
	if f.sel.Dir != "" && (cmd.Flags().Changed("scope") || f.sel.NoClaudeLink) {
		return withCode(exitUsage, "--dir cannot be combined with --scope or --no-claude-link")
	}
	return nil
}

func skillCmd(o *rootOpts) *cobra.Command {
	cmd := &cobra.Command{
		Use:   "skill",
		Short: "Install and update the agent skill that teaches AI agents to use redrop",
		Long: `The CLI carries an Agent Skills directory (SKILL.md, a page template, and
references/cli-guide.md generated from "redrop guide") that teaches coding
agents to publish with redrop. Install it once; it stays in step with the
CLI: "redrop self-update" refreshes it, and "redrop whoami" says when it is
older than the CLI.

The files live once, in the cross-agent directory, and Claude Code (which
reads only .claude/skills) gets a symlink to them:
  --scope user      ~/.agents/skills/redrop
                    ~/.claude/skills/redrop -> ../../.agents/skills/redrop
  --scope project   ./.agents/skills/redrop
                    ./.claude/skills/redrop -> ../../.agents/skills/redrop
With CLAUDE_CONFIG_DIR set, the user link is $CLAUDE_CONFIG_DIR/skills/redrop.

An install is managed: .redrop-skill.json records the CLI version and the
SHA-256 of each file, and the link is redrop's when it points at the skill
directory. Only managed, unmodified content is replaced without --force.
None of these commands contacts the server.`,
		Example: `  redrop skill install
  redrop skill install --scope project
  redrop skill status
  redrop skill show`,
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error { return cmd.Help() },
	}
	cmd.AddCommand(skillInstallCmd(o), skillUpdateCmd(o), skillStatusCmd(o), skillUninstallCmd(o), skillShowCmd(o))
	return cmd
}

func skillInstallCmd(o *rootOpts) *cobra.Command {
	var (
		f     skillSelectionFlags
		force bool
	)
	cmd := &cobra.Command{
		Use:   "install",
		Short: "Install or refresh the redrop agent skill",
		Long: `Install the skill that matches this CLI into .agents/skills/redrop of your
home directory (--scope user, the default) or the current directory
(--scope project). When Claude Code's directory for that scope exists
(~/.claude or $CLAUDE_CONFIG_DIR, or ./.claude), .claude/skills/redrop
becomes a symlink to it: relative (../../.agents/skills/redrop) where that
resolves, absolute otherwise. --no-claude-link skips the link. Where
symlinks can't be made (Windows, or an error) install prints the command
to make the link by hand instead; the files are never copied twice.
--dir PATH installs into exactly PATH, with no link.

Installing over a managed, unmodified install refreshes it. A skill
directory that exists but is not managed by redrop, is a symlink, or has
files changed, added or removed locally is refused (exit 2), and so is a
.claude/skills/redrop that is not redrop's link (a directory, or a link to
somewhere else); nothing is written then. --force moves such a directory
aside to PATH.bak-<UTC time> (an agent may load that copy as a second
skill until you delete it) and replaces a symlink without touching its
target.

The skill is built in a temporary directory beside the target and renamed
into place (directories 0755, files 0644).`,
		Example: `  redrop skill install
  redrop skill install --scope project
  redrop skill install --no-claude-link
  redrop skill install --dir ./tools/skills/redrop
  redrop skill install --force    # replace a hand-made copy or a dotfiles symlink`,
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			if err := f.validate(cmd); err != nil {
				return err
			}
			m, env, err := skillManager()
			if err != nil {
				return mapErr(err)
			}
			targets, err := env.InstallTargets(m.FS, f.sel)
			if err != nil {
				return mapErr(err)
			}
			results, err := m.Install(targets, force)
			return o.reportSkillResults(cmd, m, results, err, false)
		},
	}
	f.register(cmd)
	cmd.Flags().BoolVar(&f.sel.NoClaudeLink, "no-claude-link", false, "do not link .claude/skills/redrop to the skill")
	cmd.Flags().BoolVar(&force, "force", false, "replace an unmanaged, symlinked or locally changed skill or link (moved aside, or the link replaced)")
	return cmd
}

func skillUpdateCmd(o *rootOpts) *cobra.Command {
	var quiet bool
	cmd := &cobra.Command{
		Use:   "update",
		Short: "Refresh every managed install of the agent skill",
		Long: `Refresh each managed install in ~/.agents/skills/redrop and
./.agents/skills/redrop to match this CLI. Links need no update.
Unmanaged directories are left alone. A managed install with local changes
is refused (exit 2) while the others are still updated. For a directory
installed with --dir, run "redrop skill install --dir PATH" again.`,
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			m, env, err := skillManager()
			if err != nil {
				return mapErr(err)
			}
			results, err := m.Update(env.KnownTargets())
			return o.reportSkillResults(cmd, m, results, err, quiet)
		},
	}
	// --quiet prints only what changed; self-update runs the new binary with it.
	cmd.Flags().BoolVar(&quiet, "quiet", false, "print only installs that changed or were refused")
	cmd.Flags().MarkHidden("quiet")
	return cmd
}

func skillStatusCmd(o *rootOpts) *cobra.Command {
	return &cobra.Command{
		Use:   "status",
		Short: "Show where the agent skill is installed and whether it is current",
		Long: `For the user and project scopes, show the skill directory: whether redrop
manages it, the CLI version that installed it, and its state:

  absent      nothing installed
  current     managed and matches this CLI
  outdated    managed, from another CLI version; run "redrop skill update"
  modified    managed, but files were changed, added or removed locally
  unmanaged   a directory redrop did not install
  symlink     the skill directory is a symlink (for example into dotfiles)
  unreadable  could not be inspected

and its Claude Code link: linked, absent, no_claude_dir (no ~/.claude or
./.claude), foreign_symlink (points elsewhere), managed_directory (a copy
redrop may replace), foreign, or unreadable.`,
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			m, env, err := skillManager()
			if err != nil {
				return mapErr(err)
			}
			sts := m.Status(env.KnownTargets())
			if o.json {
				return printJSON(map[string]any{"cli_version": version, "content_sha256": m.Bundle.ContentSHA256, "locations": sts})
			}
			printSkillStatus(cmd.OutOrStdout(), m, sts)
			return nil
		},
	}
}

func skillUninstallCmd(o *rootOpts) *cobra.Command {
	var (
		f   skillSelectionFlags
		yes bool
	)
	cmd := &cobra.Command{
		Use:   "uninstall",
		Short: "Remove managed installs of the agent skill",
		Long: `Remove the redrop skill from a scope (default: user): its Claude Code link
when it is redrop's, and the managed skill directory. Only files whose
content still matches the manifest are removed: locally changed or added
files stay and are listed. Unmanaged directories and other symlinks are
skipped. Non-interactive use requires --yes.`,
		Example: `  redrop skill uninstall --yes
  redrop skill uninstall --scope project --yes`,
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			if err := f.validate(cmd); err != nil {
				return err
			}
			m, env, err := skillManager()
			if err != nil {
				return mapErr(err)
			}
			targets, err := env.Targets(f.sel)
			if err != nil {
				return mapErr(err)
			}
			var managed []string
			for _, st := range m.Status(targets) {
				if st.ClaudeLink != nil && st.ClaudeLink.State == agentskill.LinkLinked {
					managed = append(managed, st.ClaudeLink.Path+" (link)")
				}
				if st.State.Managed() {
					managed = append(managed, st.Dir)
				}
			}
			if len(managed) > 0 && !yes {
				if !isTTY(os.Stdin) {
					return withCode(exitUsage, "refusing to uninstall without --yes when not interactive")
				}
				fmt.Fprintf(os.Stderr, "Remove the redrop skill:\n  %s\n[y/N] ", strings.Join(managed, "\n  "))
				line, _ := bufio.NewReader(os.Stdin).ReadString('\n')
				if a := strings.ToLower(strings.TrimSpace(line)); a != "y" && a != "yes" {
					return withCode(exitGeneral, "cancelled")
				}
			}
			results, err := m.Uninstall(targets)
			return o.reportSkillResults(cmd, m, results, err, false)
		},
	}
	f.register(cmd)
	cmd.Flags().BoolVarP(&yes, "yes", "y", false, "do not ask for confirmation")
	return cmd
}

func skillShowCmd(o *rootOpts) *cobra.Command {
	return &cobra.Command{
		Use:   "show [FILE]",
		Short: "Print the skill's SKILL.md (or another of its files) without installing",
		Long: `Print a file of the skill this CLI installs, SKILL.md by default, without
writing anything. FILE is a path inside the skill, such as
templates/doc-page.html or references/cli-guide.md.`,
		Args: cobra.MaximumNArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			b, err := agentskill.NewBundle(version, guide)
			if err != nil {
				return err
			}
			name := "SKILL.md"
			if len(args) == 1 {
				name = strings.TrimPrefix(args[0], "./")
			}
			data, ok := b.File(name)
			if !ok {
				return withCode(exitUsage, "the skill has no file %q; it has: %s", name, strings.Join(b.Paths(), ", "))
			}
			_, err = cmd.OutOrStdout().Write(data)
			return err
		},
	}
}

// reportSkillResults prints results (JSON or text) on stdout and warnings
// on stderr, then returns err mapped to an exit code. A refusal still
// prints what happened.
func (o *rootOpts) reportSkillResults(cmd *cobra.Command, m *agentskill.Manager, results []agentskill.Result, err error, quiet bool) error {
	if results == nil {
		results = []agentskill.Result{}
	}
	for _, r := range results {
		if r.Warning != "" {
			fmt.Fprintf(cmd.ErrOrStderr(), "redrop: warning: %s\n", r.Warning)
		}
		if r.Backup != "" && !o.json {
			fmt.Fprintf(cmd.ErrOrStderr(), "note: the previous content of %s is in %s; an agent may load it as a second redrop skill until you delete it\n", r.Dir, r.Backup)
		}
	}
	if o.json {
		if perr := printJSON(map[string]any{"cli_version": version, "content_sha256": m.Bundle.ContentSHA256, "results": results}); perr != nil {
			return perr
		}
		return mapErr(err)
	}
	out := cmd.OutOrStdout()
	if len(results) == 0 && !quiet && err == nil {
		fmt.Fprintln(out, "no managed install of the redrop skill found; install one with: redrop skill install")
	}
	tw := tabwriter.NewWriter(out, 0, 4, 2, ' ', 0)
	for _, r := range results {
		if quiet && (r.Action == agentskill.ActionUnchanged || r.Action == agentskill.ActionSkipped) {
			continue
		}
		fmt.Fprintf(tw, "%s\t%s\t%s\n", r.Action, r.Dir, skillResultDetail(r))
	}
	tw.Flush()
	return mapErr(err)
}

func skillResultDetail(r agentskill.Result) string {
	if r.Kind == agentskill.KindClaudeLink {
		switch r.Action {
		case agentskill.ActionLinked, agentskill.ActionUnchanged:
			return "Claude Code link -> " + r.LinkTarget + suffix(r.Reason)
		case agentskill.ActionReplaced:
			if r.Backup != "" {
				return "Claude Code link -> " + r.LinkTarget + "; the previous " + r.PreviousState + " was moved to " + r.Backup
			}
			return "Claude Code link -> " + r.LinkTarget + suffix(r.Reason)
		case agentskill.ActionRemoved:
			return "Claude Code link (it pointed to " + r.LinkTarget + ")"
		case agentskill.ActionSkipped:
			if r.Warning != "" {
				return "Claude Code link not created (see the warning)"
			}
		}
		return "Claude Code link: " + r.Reason
	}
	switch r.Action {
	case agentskill.ActionInstalled:
		return "redrop " + r.Version
	case agentskill.ActionUpdated:
		return "redrop " + r.PreviousVersion + " -> " + r.Version + suffix(r.Reason)
	case agentskill.ActionUnchanged:
		return "already matches redrop " + r.Version
	case agentskill.ActionReplaced:
		if r.Backup != "" {
			return "redrop " + r.Version + "; the previous " + r.PreviousState + " directory was moved to " + r.Backup
		}
		return "redrop " + r.Version + "; replaced the symlink to " + r.LinkTarget + " (its target was not touched)"
	case agentskill.ActionRemoved:
		if len(r.Kept) > 0 {
			return "kept locally changed files: " + strings.Join(r.Kept, ", ")
		}
		return ""
	}
	return r.Reason
}

func suffix(s string) string {
	if s == "" {
		return ""
	}
	return " (" + s + ")"
}

func printSkillStatus(w io.Writer, m *agentskill.Manager, sts []agentskill.Status) {
	fmt.Fprintf(w, "redrop CLI %s, skill content sha256 %s\n\n", version, m.Bundle.ContentSHA256[:12])
	tw := tabwriter.NewWriter(w, 0, 4, 2, ' ', 0)
	fmt.Fprintln(tw, "SCOPE\tWHAT\tSTATE\tINSTALLED BY\tPATH")
	var outdated, foreign, found bool
	for _, st := range sts {
		installed := st.InstalledVersion
		if installed == "" {
			installed = "-"
		}
		fmt.Fprintf(tw, "%s\tskill\t%s\t%s\t%s\n", st.Scope, st.State, installed, st.Dir)
		if ls := st.ClaudeLink; ls != nil {
			path := ls.Path
			if ls.Target != "" {
				path += " -> " + ls.Target
			}
			fmt.Fprintf(tw, "%s\tclaude link\t%s\t\t%s\n", st.Scope, ls.State, path)
			foreign = foreign || ls.State.Foreign()
		}
		switch st.State {
		case agentskill.StateOutdated:
			outdated = true
		case agentskill.StateModified, agentskill.StateUnmanaged, agentskill.StateSymlink:
			foreign = true
		}
		found = found || st.State != agentskill.StateAbsent
	}
	tw.Flush()
	for _, st := range sts {
		switch {
		case len(st.Changes) > 0:
			fmt.Fprintf(w, "\n%s changed locally:\n  %s\n", st.Dir, strings.Join(st.Changes, "\n  "))
		case st.State == agentskill.StateSymlink:
			fmt.Fprintf(w, "\n%s is a symlink to %s\n", st.Dir, st.LinkTarget)
		case st.Detail != "" && !st.Managed:
			fmt.Fprintf(w, "\n%s: %s\n", st.Dir, st.Detail)
		}
	}
	switch {
	case !found:
		fmt.Fprintln(w, "\nnot installed; run: redrop skill install")
	case outdated:
		fmt.Fprintln(w, "\nrun \"redrop skill update\" to bring outdated installs up to date")
	}
	if foreign {
		fmt.Fprintln(w, "\"redrop skill install --force\" replaces modified, unmanaged or symlinked content (a directory is kept as a .bak-<time> copy; a symlink's target is never touched)")
	}
}

// skillHint prints one line on w when a managed install in a known
// location is older than this CLI. It only stats and reads manifests, and
// stays silent on any problem: it is a hint, never an error.
func skillHint(w io.Writer) {
	m, env, err := skillManager()
	if err != nil {
		return
	}
	var stale []agentskill.Status
	cur, curOK := parseSemver(version)
	for _, st := range m.Stale(env.KnownTargets()) {
		// An install from a newer release (after a downgrade) is not "older".
		if inst, ok := parseSemver(st.InstalledVersion); ok && curOK && compareSemver(inst, cur) > 0 {
			continue
		}
		stale = append(stale, st)
	}
	if len(stale) == 0 {
		return
	}
	more := ""
	if len(stale) > 1 {
		more = fmt.Sprintf(" (and %d more)", len(stale)-1)
	}
	fmt.Fprintf(w, "hint: the redrop agent skill in %s%s is from redrop %s, older than this CLI (%s); run \"redrop skill update\"\n",
		stale[0].Dir, more, stale[0].InstalledVersion, version)
}

// skillRefreshTimeout bounds the skill refresh after a self-update.
var skillRefreshTimeout = 30 * time.Second

// maxSkillRefreshOutput caps what the refresh may print.
const maxSkillRefreshOutput = 16 << 10

// refreshSkillAfterSelfUpdate runs "skill update" with the newly installed
// binary, so the skill matches the CLI that now runs. It reports on stderr
// and never fails the self-update: an older binary without the command,
// a refused install or a timeout only prints a warning.
func refreshSkillAfterSelfUpdate(ctx context.Context, exe string, stderr io.Writer) {
	ctx, cancel := context.WithTimeout(ctx, skillRefreshTimeout)
	defer cancel()
	var out bytes.Buffer
	c := exec.CommandContext(ctx, exe, "skill", "update", "--quiet")
	c.Stdout = &limitedWriter{w: &out, n: maxSkillRefreshOutput}
	c.Stderr = c.Stdout
	// After a timeout, don't wait for a child of the binary that still
	// holds the output pipe.
	c.WaitDelay = time.Second
	err := c.Run()
	if out.Len() > 0 {
		fmt.Fprint(stderr, "agent skill: ", strings.ReplaceAll(strings.TrimRight(out.String(), "\n"), "\n", "\nagent skill: "), "\n")
	}
	if err != nil {
		fmt.Fprintf(stderr, "redrop: warning: the agent skill was not refreshed (%v); run \"redrop skill update\"\n", err)
	}
}

// limitedWriter keeps the first n bytes and discards the rest.
type limitedWriter struct {
	w io.Writer
	n int
}

func (l *limitedWriter) Write(p []byte) (int, error) {
	if l.n > 0 {
		k := min(len(p), l.n)
		l.w.Write(p[:k])
		l.n -= k
	}
	return len(p), nil
}
