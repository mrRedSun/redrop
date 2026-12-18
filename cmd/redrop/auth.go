package main

import (
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/spf13/cobra"
	"golang.org/x/term"

	"github.com/mrRedSun/redrop/internal/cliconfig"
	"github.com/mrRedSun/redrop/internal/client"
)

func loginCmd(o *rootOpts) *cobra.Command {
	var tokenStdin bool
	cmd := &cobra.Command{
		Use:   "login",
		Short: "Save the server URL and an API token",
		Long: `Verify and save the server URL and API token to the config file (mode 0600).
Create a token in the dashboard under Tokens. Without --token, the token is
read from stdin (--token-stdin) or prompted for without echo.

Alternatively set REDROP_URL and REDROP_TOKEN in the environment; they
override the saved login.

When you create a token, the dashboard shows a one-line command that installs
the CLI and runs this login for you (it contains the token, so it ends up in
your shell history).`,
		Example: `  redrop login --url https://redrop.example.com
  redrop login --url https://redrop.example.com --token rdp_…
  printf %s "$TOKEN" | redrop login --url https://redrop.example.com --token-stdin

  # Install and log in at once (macOS/Linux, then Windows PowerShell):
  curl -fsSL https://redrop.example.com/install.sh | REDROP_TOKEN='rdp_…' sh
  $env:REDROP_TOKEN='rdp_…'; irm https://redrop.example.com/install.ps1 | iex`,
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			cfgPath := o.configPath()
			if err := cliconfig.RefuseSymlink(cfgPath); err != nil {
				return mapErr(err)
			}
			// The server URL follows the same flag > environment > saved
			// login order as every command. The token never comes from the
			// environment or the saved login here: login replaces them, and
			// the installers keep REDROP_TOKEN out of the way on purpose.
			u := o.resolver().URL()
			if u == "" {
				return withCode(exitUsage, "--url is required")
			}
			nu, err := cliconfig.NormalizeURL(u)
			if err != nil {
				return withCode(exitUsage, "%v", err)
			}
			tok := o.token
			switch {
			case tok != "":
			case tokenStdin:
				b, err := io.ReadAll(io.LimitReader(os.Stdin, 4096))
				if err != nil {
					return err
				}
				tok = strings.TrimSpace(string(b))
			case isTTY(os.Stdin):
				fmt.Fprintf(os.Stderr, "API token for %s (create one at %s/tokens): ", nu, nu)
				b, err := term.ReadPassword(int(os.Stdin.Fd()))
				fmt.Fprintln(os.Stderr)
				if err != nil {
					return err
				}
				tok = strings.TrimSpace(string(b))
			default:
				return withCode(exitUsage, "--token or --token-stdin is required when not interactive")
			}
			if !strings.HasPrefix(tok, "rdp_") {
				return withCode(exitUsage, "that does not look like a redrop API token (they start with rdp_)")
			}
			c := client.New(nu, tok)
			c.UserAgent = "redrop/" + version
			me, err := c.Me(cmd.Context())
			if err != nil {
				return mapErr(fmt.Errorf("token check failed: %w", err))
			}
			if err := cliconfig.Save(cfgPath, cliconfig.File{URL: nu, Token: tok}); err != nil {
				return mapErr(err)
			}
			if o.json {
				return printJSON(map[string]any{"url": nu, "user": me.User.Username, "token": me.TokenName, "config": cfgPath})
			}
			fmt.Printf("Logged in to %s as %s (token %q). Saved to %s\n", nu, me.User.Username, me.TokenName, cfgPath)
			return nil
		},
	}
	cmd.Flags().BoolVar(&tokenStdin, "token-stdin", false, "read the token from stdin")
	return cmd
}

func logoutCmd(o *rootOpts) *cobra.Command {
	return &cobra.Command{
		Use:   "logout",
		Short: "Forget the saved token (the token itself stays valid until revoked in the dashboard)",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			cfgPath := o.configPath()
			cfg := cliconfig.Load(cfgPath)
			cfg.Token = ""
			if err := cliconfig.Save(cfgPath, cfg); err != nil {
				return mapErr(err)
			}
			fmt.Println("Saved token removed. Revoke it in the dashboard if it may be compromised.")
			return nil
		},
	}
}

func whoamiCmd(o *rootOpts) *cobra.Command {
	return &cobra.Command{
		Use:   "whoami",
		Short: "Show the server, user, token, and storage usage",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			c, err := o.newClient()
			if err != nil {
				return err
			}
			me, err := c.Me(cmd.Context())
			if err != nil {
				return mapErr(err)
			}
			if o.json {
				return printJSON(map[string]any{"url": c.BaseURL, "me": me})
			}
			quota := "unlimited"
			if me.User.QuotaBytes > 0 {
				quota = human(me.User.QuotaBytes)
			}
			fmt.Printf("server:   %s\nuser:     %s (%s)\ntoken:    %s\nstorage:  %s of %s, %d artifact%s\n",
				c.BaseURL, me.User.Username, me.User.Role, me.TokenName, human(me.User.UsedBytes), quota, me.User.Artifacts, plural(me.User.Artifacts))
			skillHint(cmd.ErrOrStderr())
			return nil
		},
	}
}
