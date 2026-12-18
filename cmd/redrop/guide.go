package main

import (
	_ "embed"
	"fmt"

	"github.com/spf13/cobra"
)

// guide is the usage guide printed by `redrop guide` and installed as the
// agent skill's references/cli-guide.md. It is plain Markdown in guide.md,
// which is also the source of docs/CLI.md (TestCLIDocIsGenerated).
//
//go:generate go test -run ^TestCLIDocIsGenerated$ -update-cli-doc .
//go:embed guide.md
var guide string

func guideCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "guide",
		Short: "Print a complete usage guide (written for AI agents and scripts)",
		Args:  cobra.NoArgs,
		Run: func(cmd *cobra.Command, args []string) {
			fmt.Print(guide)
		},
	}
}
