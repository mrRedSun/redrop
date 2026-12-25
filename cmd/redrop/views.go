package main

import (
	"fmt"
	"os"
	"strings"
	"text/tabwriter"

	"github.com/spf13/cobra"
)

func versionsCmd(o *rootOpts) *cobra.Command {
	return &cobra.Command{
		Use:   "versions ID|URL",
		Short: "List versions of an artifact",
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
			list, err := c.ListVersions(cmd.Context(), id)
			if err != nil {
				return mapErr(err)
			}
			if o.json {
				return printJSON(list)
			}
			w := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
			fmt.Fprintln(w, "VERSION\tCURRENT\tKIND\tFILES\tSIZE\tCREATED\tNOTE (* shown to viewers)")
			for _, v := range list {
				cur := ""
				if v.Current {
					cur = "*"
				}
				t := v.CreatedAt
				note := v.Note
				if note != "" && v.NotePublic {
					note = "* " + note
				}
				fmt.Fprintf(w, "%d\t%s\t%s\t%d\t%s\t%s\t%s\n", v.Number, cur, v.Kind, v.Files, human(v.Size), fmtTime(&t), note)
			}
			return w.Flush()
		},
	}
}

func filesCmd(o *rootOpts) *cobra.Command {
	var version int
	cmd := &cobra.Command{
		Use:   "files ID|URL",
		Short: "List files in an artifact version",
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
			fl, err := c.ListFiles(cmd.Context(), id, version)
			if err != nil {
				return mapErr(err)
			}
			if o.json {
				return printJSON(fl)
			}
			w := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
			fmt.Fprintln(w, "SIZE\tTYPE\tPATH")
			for _, f := range fl.Items {
				fmt.Fprintf(w, "%s\t%s\t%s\n", human(f.Size), strings.Split(f.ContentType, ";")[0], f.Path)
			}
			return w.Flush()
		},
	}
	cmd.Flags().IntVar(&version, "version", 0, "version number (default: current)")
	return cmd
}

func viewsCmd(o *rootOpts) *cobra.Command {
	return &cobra.Command{
		Use:   "views ID|URL",
		Short: "Show recent opens, link previews, and failed password attempts",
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
			list, err := c.ListViews(cmd.Context(), id)
			if err != nil {
				return mapErr(err)
			}
			if o.json {
				return printJSON(list)
			}
			if len(list) == 0 {
				fmt.Println("No views yet.")
				return nil
			}
			w := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
			fmt.Fprintln(w, "TIME\tEVENT\tCOUNTRY\tCLIENT")
			for _, v := range list {
				t := v.At
				country := v.Country
				if country == "" {
					country = "-"
				}
				fmt.Fprintf(w, "%s\t%s\t%s\t%s\n", fmtTime(&t), v.Outcome, country, v.Client)
			}
			return w.Flush()
		},
	}
}
