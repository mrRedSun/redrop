package main

import (
	"encoding/json"
	"fmt"
	"os"
	"strconv"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/spf13/cobra"
	"golang.org/x/term"

	"github.com/mrRedSun/redrop/internal/client"
	"github.com/mrRedSun/redrop/pkg/api"
)

func isTTY(f *os.File) bool { return term.IsTerminal(int(f.Fd())) }

func (o *rootOpts) progressFn() client.Progress {
	if o.json || !isTTY(os.Stderr) {
		return nil
	}
	start := time.Now()
	return func(sent, total int64) {
		if total < 4<<20 {
			return
		}
		pct := float64(sent) / float64(total) * 100
		fmt.Fprintf(os.Stderr, "\ruploading %5.1f%%  %s / %s  ", pct, human(sent), human(total))
		if sent >= total {
			fmt.Fprintf(os.Stderr, "\r%-60s\r", "")
			_ = start
		}
	}
}

func human(n int64) string {
	const unit = 1000
	if n < unit {
		return fmt.Sprintf("%d B", n)
	}
	div, exp := int64(unit), 0
	for m := n / unit; m >= unit; m /= unit {
		div *= unit
		exp++
	}
	return fmt.Sprintf("%.1f %cB", float64(n)/float64(div), "kMGTPE"[exp])
}

func until(t *time.Time) string {
	if t == nil {
		return "never"
	}
	d := time.Until(*t)
	if d <= 0 {
		return "expired"
	}
	switch {
	case d < time.Hour:
		return fmt.Sprintf("in %dm", int(d.Minutes())+1)
	case d < 48*time.Hour:
		return fmt.Sprintf("in %dh", int(d.Hours()))
	default:
		return fmt.Sprintf("in %dd", int(d.Hours()/24))
	}
}

func fmtTime(t *time.Time) string {
	if t == nil {
		return "-"
	}
	return t.Local().Format("2006-01-02 15:04 MST")
}

func (o *rootOpts) printArtifact(a *api.Artifact, extra map[string]string) error {
	a = o.withKeyLink(a)
	if o.json {
		out := map[string]any{}
		b, _ := jsonRoundTrip(a)
		out = b
		for k, v := range extra {
			out[k] = v
		}
		return printJSON(out)
	}
	w := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
	fmt.Fprintf(w, "url:\t%s\n", a.URL)
	if p, ok := extra["password"]; ok {
		fmt.Fprintf(w, "password:\t%s\n", p)
	}
	fmt.Fprintf(w, "id:\t%s\n", a.ID)
	fmt.Fprintf(w, "title:\t%s\n", a.Title)
	if a.RevokedByAdmin {
		fmt.Fprintf(w, "status:\t%s by an administrator (only an administrator can restore it)\n", a.Status)
	} else {
		fmt.Fprintf(w, "status:\t%s\n", a.Status)
	}
	if a.Kind == api.KindTunnel {
		fmt.Fprintf(w, "kind:\ttunnel (%s)\n", tunnelState(a))
	} else {
		fmt.Fprintf(w, "kind:\t%s (%d file%s, %s)\n", a.Kind, a.Files, plural(a.Files), human(a.Size))
		fmt.Fprintf(w, "version:\t%d of %d\n", a.Version, a.Versions)
	}
	fmt.Fprintf(w, "expires:\t%s (%s)\n", fmtTime(a.ExpiresAt), until(a.ExpiresAt))
	prot := []string{}
	if a.HasPassword {
		prot = append(prot, "password")
	}
	if a.MaxViews > 0 {
		prot = append(prot, fmt.Sprintf("max %d view%s", a.MaxViews, plural(a.MaxViews)))
	}
	if len(prot) == 0 {
		prot = append(prot, "anyone with the link")
	}
	fmt.Fprintf(w, "access:\t%s\n", strings.Join(prot, ", "))
	views := strconv.Itoa(a.Views)
	if a.MaxViews > 0 {
		views += "/" + strconv.Itoa(a.MaxViews)
	}
	if a.Previews > 0 {
		views += fmt.Sprintf(" (+%d link previews)", a.Previews)
	}
	fmt.Fprintf(w, "views:\t%s\n", views)
	info := "shown"
	if !a.InfoButton {
		info = "hidden (direct view)"
	}
	fmt.Fprintf(w, "info button:\t%s\n", info)
	if a.Kind != api.KindTunnel {
		old := "viewers see the list only"
		if a.OldVersions {
			old = "viewers can open them"
		}
		fmt.Fprintf(w, "older versions:\t%s\n", old)
	}
	fb := "off"
	switch {
	case a.Feedback && a.InfoButton:
		fb = "on (viewers can comment; read with redrop feedback " + a.ID + ")"
	case a.Feedback:
		fb = "on, but closed while the info button is hidden"
	}
	fmt.Fprintf(w, "feedback:\t%s\n", fb)
	if a.Kind != api.KindTunnel && !a.E2E {
		fmt.Fprintf(w, "browse files:\t%s\n", browseFilesStatus(a))
	}
	if a.E2E {
		e2e := "end-to-end encrypted (the key is the link's #k= part; the server never had it)"
		if !strings.Contains(a.URL, "#k=") {
			e2e = "end-to-end encrypted; this machine has no key, so the url above opens nothing: use the full link from share"
		}
		fmt.Fprintf(w, "e2e:\t%s\n", e2e)
	}
	if a.PurgeAt != nil {
		fmt.Fprintf(w, "deleted at:\t%s\n", fmtTime(a.PurgeAt))
	}
	return w.Flush()
}

// tunnelState is a tunnel's connection: online while its redrop tunnel runs.
func tunnelState(a *api.Artifact) string {
	if a.Online {
		return "online"
	}
	return "offline"
}

func plural(n int) string {
	if n == 1 {
		return ""
	}
	return "s"
}

// browseFilesStatus describes "Browse files" for a: a single file always has
// it, so the setting changes nothing there.
func browseFilesStatus(a *api.Artifact) string {
	switch {
	case a.Kind != api.KindBundle:
		return "always on (a single file's name is not secret; the setting has no effect)"
	case a.BrowseFiles:
		return "on (viewers can list every file, in every version)"
	}
	return "off (only single files and folders without a start page)"
}

func listCmd(o *rootOpts) *cobra.Command {
	var status, search string
	cmd := &cobra.Command{
		Use:     "list",
		Aliases: []string{"ls"},
		Short:   "List your artifacts",
		Example: `  redrop list
  redrop list --status active
  redrop list --search report --json`,
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			c, err := o.newClient()
			if err != nil {
				return err
			}
			list, err := c.ListArtifacts(cmd.Context(), search, status)
			if err != nil {
				return mapErr(err)
			}
			if o.json {
				return printJSON(list)
			}
			if len(list) == 0 {
				fmt.Println("No artifacts.")
				return nil
			}
			w := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
			fmt.Fprintln(w, "ID\tSTATUS\tKIND\tSIZE\tVIEWS\tEXPIRES\tACCESS\tTITLE")
			for _, a := range list {
				views := strconv.Itoa(a.Views)
				if a.MaxViews > 0 {
					views += "/" + strconv.Itoa(a.MaxViews)
				}
				acc := "link"
				if a.HasPassword {
					acc = "password"
				}
				title := a.Title
				if len(title) > 48 {
					title = title[:47] + "…"
				}
				status, size := a.Status, human(a.Size)
				if a.Kind == api.KindTunnel {
					size = "-"
					if a.Status == api.StatusActive {
						status = tunnelState(&a)
					}
				}
				fmt.Fprintf(w, "%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n", a.ID, status, a.Kind, size, views, until(a.ExpiresAt), acc, title)
			}
			return w.Flush()
		},
	}
	cmd.Flags().StringVar(&status, "status", "", "filter: active, expired, exhausted, revoked")
	cmd.Flags().StringVarP(&search, "search", "s", "", "search title, ID, or token name")
	return cmd
}

func infoCmd(o *rootOpts) *cobra.Command {
	return &cobra.Command{
		Use:     "info ID|URL|-",
		Aliases: []string{"show", "get"},
		Short:   "Show details of an artifact",
		Args:    cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			c, err := o.newClient()
			if err != nil {
				return err
			}
			ref, err := linkFromStdin(args[0])
			if err != nil {
				return err
			}
			id, err := resolveID(cmd.Context(), c, ref)
			if err != nil {
				return err
			}
			a, err := c.GetArtifact(cmd.Context(), id)
			if err != nil {
				return mapErr(err)
			}
			return o.printArtifact(a, nil)
		},
	}
}

func jsonRoundTrip(v any) (map[string]any, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	out := map[string]any{}
	return out, json.Unmarshal(b, &out)
}
