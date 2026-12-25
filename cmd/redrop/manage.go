package main

import (
	"bufio"
	"context"
	"fmt"
	"net/url"
	"os"
	"strconv"
	"strings"

	"github.com/spf13/cobra"

	"github.com/mrRedSun/redrop/internal/client"
	"github.com/mrRedSun/redrop/internal/ids"
	"github.com/mrRedSun/redrop/pkg/api"
)

// resolveID accepts an artifact ID, its link, or the link's slug. A #k= key
// (or any fragment) is cut off first: it never reaches the server. Anything
// that is not one of those shapes is refused before any request.
func resolveID(ctx context.Context, c *client.Client, arg string) (string, error) {
	arg = strings.TrimSpace(withoutFragment(arg))
	slug, err := artifactSlug(arg)
	if err != nil || slug == "" {
		return arg, err
	}
	list, err := c.ListArtifacts(ctx, "", "all")
	if err != nil {
		return "", mapErr(err)
	}
	for _, a := range list {
		if s, _ := artifactSlug(a.URL); s == slug {
			return a.ID, nil
		}
	}
	return "", withCode(exitNotFound, "no artifact of yours has the link with %s", slug)
}

// artifactSlug returns the slug named by a link (https://<slug>.<content-domain>/,
// or an end-to-end encrypted link https://<app>/e/<slug>; scheme optional)
// or a bare slug, and "" for an artifact ID. Anything else
// is a usage error that doesn't echo the argument: it may hold a key whose
// "#" was percent-encoded (ID%23k=...), and only an ID, a slug or a link's
// slug ever goes to the server.
func artifactSlug(arg string) (string, error) {
	arg = strings.TrimSpace(arg)
	switch {
	case ids.ValidSlug(arg):
		return arg, nil
	case ids.ValidID(arg):
		return "", nil
	case strings.Contains(arg, "://") || strings.Contains(arg, "."):
		raw := arg
		if !strings.Contains(raw, "://") {
			raw = "https://" + raw
		}
		if u, err := url.Parse(raw); err == nil {
			label, _, _ := strings.Cut(strings.ToLower(u.Hostname()), ".")
			if ids.ValidSlug(label) {
				return label, nil
			}
			if s, ok := strings.CutPrefix(u.Path, api.E2EIntakePrefix); ok && ids.ValidSlug(strings.TrimSuffix(s, "/")) {
				return strings.TrimSuffix(s, "/"), nil
			}
		}
	}
	return "", withCode(exitUsage, "not an artifact ID or link: an ID is %d characters of a-z and 2-7, a link looks like https://amber-otter-quilt-river.usercontent.example/", ids.IDLen)
}

func setCmd(o *rootOpts) *cobra.Command {
	var vf viewerFlags
	af := newAccessFlags(accessCaps{Password: true, NoPassword: true, MaxViews: true, Help: accessHelp{
		TTL:          "new lifetime counted from now: 30m, 12h, 7d, 2w, never",
		Password:     "set a password",
		PasswordFile: "read the new password from FILE (- for stdin)",
		Generate:     "set a generated password and print it",
		MaxViews:     "total number of opens allowed",
	}})
	var title string
	var resetViews, unlimited bool
	cmd := &cobra.Command{
		Use:   "set ID|URL",
		Short: "Change title, expiry, password, view limit, or viewer settings",
		Long: `Change settings of an existing artifact. Only the flags you pass change.
Changing the password signs out everyone who already unlocked the link.
--browse-files / --no-browse-files open or close "Browse files" for a site
(a bundle with a start page) at once, in every version.`,
		Example: `  redrop set k2j4m9qx7d4a --ttl 30d
  redrop set k2j4m9qx7d4a --ttl never
  redrop set k2j4m9qx7d4a --password-generate
  redrop set k2j4m9qx7d4a --no-password --unlimited
  redrop set k2j4m9qx7d4a --max-views 5 --reset-views
  redrop set k2j4m9qx7d4a --no-info
  redrop set k2j4m9qx7d4a --feedback
  redrop set k2j4m9qx7d4a --browse-files`,
		Args: cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			c, err := o.newClient()
			if err != nil {
				return err
			}
			req := &api.UpdateArtifactRequest{}
			f := cmd.Flags()
			if f.Changed("title") {
				req.Title = &title
			}
			access, err := af.Resolve(false)
			if err != nil {
				return err
			}
			req.TTL, req.Password, req.MaxViews = access.TTL, access.Password, access.MaxViews
			extra := map[string]string{}
			if access.Generated != "" {
				extra["password"] = access.Generated
			}
			if f.Changed("max-views") && unlimited {
				return withCode(exitUsage, "--max-views conflicts with --unlimited")
			}
			if unlimited {
				zero := 0
				req.MaxViews = &zero
			}
			req.ResetViews = resetViews
			vs, err := vf.values()
			if err != nil {
				return err
			}
			req.SPA = vs.SPA
			req.InfoButton, req.OldVersions, req.Feedback, req.BrowseFiles = vs.Info, vs.OldVersions, vs.Feedback, vs.BrowseFiles
			if req.Title == nil && req.TTL == nil && req.Password == nil && req.MaxViews == nil && !req.ResetViews && req.SPA == nil && req.InfoButton == nil && req.OldVersions == nil && req.Feedback == nil && req.BrowseFiles == nil {
				return withCode(exitUsage, "nothing to change; see `redrop set --help`")
			}
			id, err := resolveID(cmd.Context(), c, args[0])
			if err != nil {
				return err
			}
			a, err := c.UpdateArtifact(cmd.Context(), id, req)
			if err != nil {
				return mapErr(err)
			}
			warnFeedbackClosed(a, req.InfoButton, req.Feedback)
			return o.printArtifact(a, extra)
		},
	}
	f := cmd.Flags()
	f.StringVarP(&title, "title", "t", "", "new title")
	af.register(cmd)
	f.BoolVar(&unlimited, "unlimited", false, "remove the view limit")
	f.BoolVar(&resetViews, "reset-views", false, "reset the view counter to zero")
	vf.registerSPA(cmd)
	vf.register(cmd)
	return cmd
}

func revokeCmd(o *rootOpts, revoke bool) *cobra.Command {
	use, short := "revoke ID|URL", "Disable a link immediately (reversible with restore)"
	if !revoke {
		use, short = "restore ID|URL", "Re-enable a revoked link"
	}
	return &cobra.Command{
		Use:   use,
		Short: short,
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			c, err := o.newClient()
			if err != nil {
				return err
			}
			id, err := resolveID(cmd.Context(), c, args[0])
			if err != nil {
				return err
			}
			a, err := c.UpdateArtifact(cmd.Context(), id, &api.UpdateArtifactRequest{Revoked: &revoke})
			if err != nil {
				return mapErr(err)
			}
			return o.printArtifact(a, nil)
		},
	}
}

func rotateCmd(o *rootOpts) *cobra.Command {
	return &cobra.Command{
		Use:   "rotate ID|URL",
		Short: "Replace the link with a new four-word one; the old URL stops working",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			c, err := o.newClient()
			if err != nil {
				return err
			}
			id, err := resolveID(cmd.Context(), c, args[0])
			if err != nil {
				return err
			}
			a, err := c.RotateArtifact(cmd.Context(), id)
			if err != nil {
				return mapErr(err)
			}
			return o.printArtifact(a, nil)
		},
	}
}

func deleteCmd(o *rootOpts) *cobra.Command {
	var yes bool
	cmd := &cobra.Command{
		Use:     "delete ID|URL...",
		Aliases: []string{"rm"},
		Short:   "Permanently delete artifacts and all their versions",
		Long:    "Permanently delete artifacts. This cannot be undone. Non-interactive use requires --yes.",
		Example: "  redrop delete k2j4m9qx7d4a --yes",
		Args:    cobra.MinimumNArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			c, err := o.newClient()
			if err != nil {
				return err
			}
			if !yes {
				if !isTTY(os.Stdin) {
					return withCode(exitUsage, "refusing to delete without --yes when not interactive")
				}
				fmt.Fprintf(os.Stderr, "Permanently delete %d artifact%s? [y/N] ", len(args), plural(len(args)))
				line, _ := bufio.NewReader(os.Stdin).ReadString('\n')
				if a := strings.ToLower(strings.TrimSpace(line)); a != "y" && a != "yes" {
					return withCode(exitGeneral, "cancelled")
				}
			}
			deleted := []string{}
			for _, arg := range args {
				id, err := resolveID(cmd.Context(), c, arg)
				if err != nil {
					return err
				}
				if err := c.DeleteArtifact(cmd.Context(), id); err != nil {
					return mapErr(fmt.Errorf("%s: %w", arg, err))
				}
				deleted = append(deleted, id)
				if err := o.keys().Forget(c.BaseURL, id); err != nil {
					fmt.Fprintf(os.Stderr, "redrop: warning: could not remove the key of %s from %s: %v\n", id, o.keys().Path(), err)
				}
				if !o.json {
					fmt.Println("deleted", id)
				}
			}
			if o.json {
				return printJSON(map[string]any{"deleted": deleted})
			}
			return nil
		},
	}
	cmd.Flags().BoolVarP(&yes, "yes", "y", false, "do not ask for confirmation")
	return cmd
}

func rollbackCmd(o *rootOpts) *cobra.Command {
	return &cobra.Command{
		Use:     "rollback ID|URL VERSION",
		Aliases: []string{"activate"},
		Short:   "Make an earlier (or later) version current",
		Example: "  redrop rollback k2j4m9qx7d4a 2",
		Args:    cobra.ExactArgs(2),
		RunE: func(cmd *cobra.Command, args []string) error {
			n, err := strconv.Atoi(args[1])
			if err != nil || n < 1 {
				return withCode(exitUsage, "VERSION must be a positive number")
			}
			c, err := o.newClient()
			if err != nil {
				return err
			}
			id, err := resolveID(cmd.Context(), c, args[0])
			if err != nil {
				return err
			}
			a, err := c.ActivateVersion(cmd.Context(), id, n)
			if err != nil {
				return mapErr(err)
			}
			return o.printArtifact(a, nil)
		},
	}
}
