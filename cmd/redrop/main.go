// Command redrop shares files, HTML pages, and folders through a redrop server.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/signal"
	"strings"
	"syscall"

	"github.com/spf13/cobra"

	"github.com/mrRedSun/redrop/internal/agentskill"
	"github.com/mrRedSun/redrop/internal/cliconfig"
	"github.com/mrRedSun/redrop/internal/client"
)

// Build stamps, set with -ldflags at build time. A plain `go build` leaves
// version "dev" and the commit and date empty; release and CI builds always
// stamp all three.
var (
	version = "dev"
	commit  = ""
	date    = ""
)

// rootOpts are the settings of one root command: the global flags and the
// server its commands talk to. Each newRootCmd call has its own, so commands
// and tests share no state.
type rootOpts struct {
	url, token, config string
	json               bool
	server             string // the server URL newClient resolved, for the key store
}

func (o *rootOpts) configPath() string { return cliconfig.Path(o.config) }

// keys is the end-to-end key store next to the config file.
func (o *rootOpts) keys() *cliconfig.KeyStore { return cliconfig.NewKeyStore(o.configPath()) }

// resolver applies flags > environment > saved login.
func (o *rootOpts) resolver() cliconfig.Resolver {
	return cliconfig.Resolver{Flags: cliconfig.Flags{URL: o.url, Token: o.token}, Saved: cliconfig.Load(o.configPath())}
}

// newClient builds the API client from the resolved URL and token.
func (o *rootOpts) newClient() (*client.Client, error) {
	r := o.resolver()
	u, t := r.URL(), r.Token()
	if u == "" || t == "" {
		return nil, withCode(exitConfig, "not configured: run `redrop login --url https://your-server --token rdp_…` or set REDROP_URL and REDROP_TOKEN")
	}
	nu, err := cliconfig.NormalizeURL(u)
	if err != nil {
		return nil, withCode(exitConfig, "%v", err)
	}
	c := client.New(nu, t)
	c.UserAgent = "redrop/" + version
	o.server = nu
	return c, nil
}

// mapErr converts API and skill errors into exit codes.
func mapErr(err error) error {
	if err == nil {
		return nil
	}
	var ee *exitError
	if errors.As(err, &ee) {
		return err
	}
	var skillRefused *agentskill.RefusedError
	var skillUsage *agentskill.UsageError
	var localUsage *cliconfig.UsageError
	if errors.As(err, &skillRefused) || errors.As(err, &skillUsage) || errors.As(err, &localUsage) {
		return &exitError{code: exitUsage, err: err}
	}
	var skillConfig *agentskill.ConfigError
	if errors.As(err, &skillConfig) {
		return &exitError{code: exitConfig, err: err}
	}
	if errors.Is(err, client.ErrEmptyDirectory) {
		return &exitError{code: exitUsage, err: err} // as when the server rejected it
	}
	var usage *client.UsageError
	if errors.As(err, &usage) {
		return &exitError{code: exitUsage, err: err}
	}
	var ne *client.NetworkError
	if errors.As(err, &ne) {
		return &exitError{code: exitNetwork, err: err}
	}
	return &exitError{code: exitForStatus(client.StatusOf(err)), err: err}
}

func printJSON(v any) error {
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	enc.SetEscapeHTML(false)
	return enc.Encode(v)
}

// printJSONLine writes one compact JSON line, for streaming output.
func printJSONLine(v any) {
	enc := json.NewEncoder(os.Stdout)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		fmt.Fprintf(os.Stderr, "redrop: writing JSON output failed: %v\n", err)
	}
}

func main() {
	root := newRootCmd()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	err := root.ExecuteContext(ctx)
	if err == nil {
		os.Exit(exitOK)
	}
	code, fields := exitCodeOf(err)
	if jsonOut, _ := root.PersistentFlags().GetBool("json"); jsonOut {
		fields["error"], fields["exit_code"] = err.Error(), code
		enc := json.NewEncoder(os.Stderr)
		enc.SetEscapeHTML(false)
		enc.Encode(fields)
	} else {
		fmt.Fprintln(os.Stderr, "redrop: "+err.Error())
	}
	os.Exit(code)
}

// exitCodeOf is the exit code of a failed command and the extra fields of
// its --json error object. Errors that carry no code exit with exitGeneral.
func exitCodeOf(err error) (int, map[string]any) {
	fields := map[string]any{}
	var ee *exitError
	if !errors.As(err, &ee) {
		return exitGeneral, fields
	}
	for k, v := range ee.fields {
		fields[k] = v
	}
	return ee.code, fields
}

// usageError is a mistake in the command line itself: an unknown command or
// flag, a missing required flag, or the wrong number of arguments.
func usageError(c *cobra.Command, err error) error {
	return withCode(exitUsage, "%v\nRun '%s --help' for usage.", err, c.CommandPath())
}

// unknownCommand is the argument check of a command that only groups
// subcommands: any argument names a subcommand that does not exist. (Cobra
// itself catches that only at the root, and with an error that has no exit
// code.)
func unknownCommand(c *cobra.Command, args []string) error {
	if len(args) == 0 {
		return nil
	}
	msg := fmt.Sprintf("unknown command %q for %q", args[0], c.CommandPath())
	if s := c.SuggestionsFor(args[0]); len(s) > 0 {
		msg += "\n\nDid you mean this?\n\t" + strings.Join(s, "\n\t")
	}
	return errors.New(msg)
}

// typeUsageErrors makes cobra's own command-line errors below c usage
// errors (exitUsage): unknown subcommands, argument counts, and missing
// required flags or broken flag groups. Flag parsing errors go through the
// root's flag error func instead.
func typeUsageErrors(c *cobra.Command) {
	if c.HasSubCommands() && !c.Runnable() {
		// Runnable, so cobra checks its arguments instead of printing help
		// and exiting 0 for "redrop no-such-command". Its usage line stays
		// without "[flags]": run bare, it still only prints its help.
		c.Args = unknownCommand
		c.RunE = func(c *cobra.Command, _ []string) error { return c.Help() }
		c.DisableFlagsInUseLine = true
	}
	if check := c.Args; check != nil {
		c.Args = func(c *cobra.Command, args []string) error {
			if err := check(c, args); err != nil {
				return usageError(c, err)
			}
			return nil
		}
	}
	if c.Runnable() {
		// Cobra checks these itself after PreRunE, with untyped errors; by
		// then they have passed. A command's own pre-run hook runs after
		// them, as it would without this.
		pre, preE := c.PreRun, c.PreRunE
		c.PreRun = nil
		c.PreRunE = func(c *cobra.Command, args []string) error {
			if err := c.ValidateRequiredFlags(); err != nil {
				return usageError(c, err)
			}
			if err := c.ValidateFlagGroups(); err != nil {
				return usageError(c, err)
			}
			if preE != nil {
				return preE(c, args)
			}
			if pre != nil {
				pre(c, args)
			}
			return nil
		}
	}
	for _, sub := range c.Commands() {
		typeUsageErrors(sub)
	}
}

func newRootCmd() *cobra.Command {
	o := &rootOpts{}
	root := &cobra.Command{
		Use:   "redrop",
		Short: "Share files, HTML pages, and folders through expiring links",
		Long: `redrop publishes artifacts (an HTML page, any file, or a whole folder/static
site) to your redrop server and prints a private, unguessable link that can
expire, require a password, or work only once.

Every artifact gets its own isolated origin, named by four random words
(https://amber-otter-quilt-river.<content-domain>/), so shared HTML/JS runs
safely. Links are not indexed by search engines. Commands that take an ID also
accept the link or its four-word part; older 26-character links still work.

Quick start:
  redrop login --url https://redrop.example.com      # paste an API token
  redrop share report.html                           # prints the link
  redrop share ./dist --ttl 2d --password-generate   # share a folder/site
  redrop share secret.pdf --once                     # one-time link
  redrop update <id> report.html                     # new version, same link
  redrop list                                        # what am I sharing?

Agents: run "redrop guide" for a complete usage guide, use --json for
machine-readable output, and check exit codes (listed in the guide).`,
		SilenceUsage:  true,
		SilenceErrors: true,
		Version:       version,
	}
	root.SetVersionTemplate("redrop {{.Version}}\n")
	pf := root.PersistentFlags()
	pf.StringVar(&o.url, "url", "", "server URL (overrides REDROP_URL and saved login)")
	pf.StringVar(&o.token, "token", "", "API token (overrides REDROP_TOKEN and saved login)")
	pf.StringVar(&o.config, "config", "", "config file path (default: user config dir/redrop/config.json, or REDROP_CONFIG)")
	pf.BoolVar(&o.json, "json", false, "print machine-readable JSON to stdout")
	root.SetFlagErrorFunc(usageError)

	root.AddGroup(&cobra.Group{ID: "share", Title: "Sharing:"}, &cobra.Group{ID: "manage", Title: "Managing artifacts:"}, &cobra.Group{ID: "setup", Title: "Setup:"})
	for _, c := range []*cobra.Command{shareCmd(o), updateCmd(o), watchCmd(o), tunnelCmd(o), reviewCmd(o)} {
		c.GroupID = "share"
		root.AddCommand(c)
	}
	for _, c := range []*cobra.Command{listCmd(o), infoCmd(o), setCmd(o), revokeCmd(o, true), revokeCmd(o, false), rotateCmd(o), deleteCmd(o), versionsCmd(o), rollbackCmd(o), filesCmd(o), viewsCmd(o), feedbackCmd(o)} {
		c.GroupID = "manage"
		root.AddCommand(c)
	}
	for _, c := range []*cobra.Command{loginCmd(o), logoutCmd(o), whoamiCmd(o), guideCmd(), skillCmd(o), versionCmd(o), selfUpdateCmd(o)} {
		c.GroupID = "setup"
		root.AddCommand(c)
	}
	root.SetHelpCommandGroupID("setup")
	root.SetCompletionCommandGroupID("setup")
	// Cobra adds these when it runs; added now, typeUsageErrors covers them.
	root.InitDefaultHelpCmd()
	root.InitDefaultCompletionCmd()
	typeUsageErrors(root)
	return root
}
