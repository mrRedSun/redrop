package main

import (
	"errors"
	"fmt"
	"os"
	"sync"
	"time"

	"github.com/spf13/cobra"

	"github.com/mrRedSun/redrop/internal/client"
)

// watchEvent is one --json output line per publish or non-fatal notice.
type watchEvent struct {
	Event   string `json:"event"`
	ID      string `json:"id"`
	Version int    `json:"version,omitempty"`
	URL     string `json:"url,omitempty"`
	Attempt int    `json:"attempt,omitempty"`
	DelayMS int64  `json:"delay_ms,omitempty"`
	Error   string `json:"error,omitempty"`
	At      string `json:"at"`
}

// noticeEvents is the --json wire name of each notice kind. It is the CLI
// contract, kept here so renaming a library constant cannot change it.
var noticeEvents = map[client.NoticeKind]string{
	client.NoticeRetry:         "retry",
	client.NoticeWatchError:    "watch_error",
	client.NoticeRootVanished:  "root_vanished",
	client.NoticeRewatchFailed: "rewatch_failed",
	client.NoticeTreeChanged:   "tree_changed",
	client.NoticeEmptyTree:     "empty_folder",
	client.NoticeLiveOn:        "live_on",
	client.NoticeLiveError:     "live_error",
	client.NoticeLiveOff:       "live_off",
}

func watchCmd(o *rootOpts) *cobra.Command {
	var cf contentFlags
	var debounce time.Duration
	var e2e, live, noLive bool
	cmd := &cobra.Command{
		Use:   "watch ID|URL|- PATH",
		Short: "Republish PATH as a new version whenever it changes",
		Long: `Watch PATH (a file or a folder, same rules as "redrop update") and publish a
new version of the artifact whenever its content changes. The link, expiry,
password, and view limit stay the same.

Edits are debounced (--debounce, default 500ms). Directory uploads use the
skip rule listed under Share in "redrop guide"; explicitly named files are
always uploaded. A watched .md file is re-rendered on each change (see
--render). PATH is checked once at startup, without uploading, so a source
that share would reject (such as a bad --entry) exits 2 before watching
starts. Identical content never publishes a version. Each publish
prints the version number and time. With --json, each publish or typed
notice (retry, watch_error, root_vanished, rewatch_failed, tree_changed,
empty_folder, live_on, live_error, live_off) is one JSON line; retries
include the upcoming attempt number and the delay before it.

Live reload is on by default (--no-live turns it off): while watch runs,
people who have the link open in redrop's viewer page see each new version
without reloading. Nothing is added to the artifact; the viewer page reloads
its frame and keeps the page and scroll position. It needs the info button
(not --no-info) and an HTML page or folder; file artifacts and direct views
(?redrop-info=0) are not reloaded, and viewers of an older version stay on
it. Reloading never uses a view, so view-limited and --once links work too.
Live mode lasts while watch runs and ends within a minute after it stops or
dies. Watch prints "live reload on", or why the server refused it, and goes
on watching either way; a refusal such as the info button being off is
retried, so turning the button on restores live reload without a restart.

If files change while a version is being packed or uploaded, or the folder
is empty (a build tool cleaned it), watch waits for the next change instead
of exiting. Ctrl-C or SIGTERM stops watching and exits 0. Network errors,
rate limiting, and server errors are retried with nominal exponential
backoff from 1s to 60s, with jitter below the cap. Rate-limit responses
honor Retry-After up to 10 minutes. Auth or not-found errors stop with the
CLI's usual exit codes.

An end-to-end encrypted artifact's versions are always encrypted with its
key (from this machine's key store, or the full link given as ID|URL or on
stdin with "-"), so the link keeps working. Watch reads the artifact at
startup and exits 2 when it is encrypted and no key is available: nothing
is uploaded. --e2e insists that the artifact is encrypted.`,
		Example: `  redrop watch k2j4m9qx7d4a report.html
  redrop watch https://amber-otter-quilt-river.usercontent.example/ ./dist --spa
  redrop watch k2j4m9qx7d4a ./site --debounce 1s --json
  redrop watch k2j4m9qx7d4a notes.md
  redrop watch k2j4m9qx7d4a report.html --no-live`,
		Args: cobra.ExactArgs(2),
		RunE: func(cmd *cobra.Command, args []string) error {
			if args[1] == "-" {
				return withCode(exitUsage, "watch needs a path on disk; stdin cannot be watched")
			}
			// Same content flags and source rules as update; --name is
			// meaningless here (no stdin), so reject it before any lookup.
			if cmd.Flags().Changed("name") {
				return withCode(exitUsage, "--name cannot be combined with watch; watch uploads the file at PATH")
			}
			if live && noLive {
				return withCode(exitUsage, "--live conflicts with --no-live")
			}
			if _, err := os.Stat(args[1]); err != nil {
				return withCode(exitUsage, "cannot watch %s: %v", args[1], err)
			}
			// The same source as share and update: --render, --entry and
			// warnings. Skipped-file counts are not printed on every publish.
			src, err := cf.source(args[1])
			if err != nil {
				return err
			}
			src.OnSkipped = nil
			if err := checkWatchSource(src); err != nil {
				return err
			}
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
			// The artifact and its key are checked at startup, not at the
			// first change: an end-to-end encrypted artifact is watched with
			// its key or not at all.
			key, err := o.keys().VersionKey(cmd.Context(), c, ref, id, e2e)
			if err != nil {
				if cmd.Context().Err() != nil {
					return nil // stopped before watching began
				}
				return mapErr(err)
			}
			opts := o.watchOptions(id, args[1], debounce)
			var up client.Uploader = c
			if key != nil {
				key := *key
				up = &client.E2EUploader{Client: c, Key: key}
				publish := opts.OnPublish
				opts.OnPublish = func(r client.WatchResult) {
					shown := *r.Artifact
					shown.URL = client.E2ELink(shown.E2ELink, key)
					r.Artifact = &shown
					publish(r)
				}
			}
			// Live reload starts once the watcher is ready and ends,
			// releasing its lease, before watch returns.
			var session liveSession
			if !noLive {
				ready := opts.OnReady
				opts.OnReady = func() {
					ready()
					session.start(cmd.Context(), c, id, opts.OnNotice)
				}
			}
			err = watchArtifact(cmd.Context(), up, id, src, opts)
			session.end()
			if err != nil {
				return mapErr(err)
			}
			if !o.json {
				fmt.Fprintln(os.Stderr, "stopped")
			}
			return nil
		},
	}
	cf.register(cmd)
	cmd.Flags().DurationVar(&debounce, "debounce", client.DefaultDebounce, "how long the tree must be quiet before publishing (e.g. 500ms, 2s)")
	cmd.Flags().BoolVar(&e2e, "e2e", false, e2eVersionFlagHelp)
	cmd.Flags().BoolVar(&live, "live", false, "reload open viewer pages on each new version (the default)")
	cmd.Flags().BoolVar(&noLive, "no-live", false, "don't reload open viewer pages")
	return cmd
}

// checkWatchSource prepares src once, the way every publish will, so a
// source each publish would reject (a bad --entry, a folder with --as html)
// exits at startup with share's message instead of at the first change.
// Nothing is uploaded and warnings are left to the publishes. A tree that
// changed while it was read, or an empty folder, is not an error: the
// watcher waits for those to settle.
func checkWatchSource(src *client.Source) error {
	check := *src
	check.Warn = nil
	p, err := client.Prepare(&check)
	switch {
	case err == nil:
		p.Close()
		return nil
	case errors.Is(err, client.ErrSourceChanged), errors.Is(err, client.ErrEmptyDirectory):
		return nil
	}
	return mapErr(err)
}

// watchArtifact is client.Watch; tests replace it to inspect the source.
var watchArtifact = client.Watch

// watchOptions keeps streaming output separate from command validation.
// Live reload notices come from their own goroutine, so output is
// serialized.
func (o *rootOpts) watchOptions(id, path string, debounce time.Duration) client.WatchOptions {
	var out sync.Mutex
	return client.WatchOptions{
		Debounce: debounce,
		Progress: o.progressFn(),
		OnPublish: func(r client.WatchResult) {
			out.Lock()
			defer out.Unlock()
			if o.json {
				printJSONLine(watchEvent{
					Event: "publish", ID: id, Version: r.Version,
					URL: r.Artifact.URL, At: r.At.Format(time.RFC3339),
				})
				return
			}
			fmt.Printf("version %d published at %s\n", r.Version, r.At.Format("2006-01-02 15:04:05 MST"))
			fmt.Println(r.Artifact.URL)
		},
		OnNotice: func(n client.Notice) {
			out.Lock()
			defer out.Unlock()
			if o.json {
				event := watchEvent{
					Event: noticeEvents[n.Kind], ID: id, Attempt: n.Attempt,
					DelayMS: n.Delay.Milliseconds(), At: time.Now().Format(time.RFC3339),
				}
				if event.Event == "" {
					event.Event = "notice"
				}
				if n.Err != nil {
					event.Error = n.Err.Error()
				}
				printJSONLine(event)
				return
			}
			switch n.Kind {
			case client.NoticeRetry:
				fmt.Fprintf(os.Stderr, "redrop: retrying in %s (attempt %d): %v\n", n.Delay.Round(100*time.Millisecond), n.Attempt, n.Err)
			case client.NoticeWatchError:
				fmt.Fprintf(os.Stderr, "redrop: watch error: %v\n", n.Err)
			case client.NoticeRootVanished:
				fmt.Fprintf(os.Stderr, "redrop: %s disappeared; waiting for it to come back\n", path)
			case client.NoticeRewatchFailed:
				fmt.Fprintf(os.Stderr, "redrop: re-watching %s failed: %v\n", path, n.Err)
			case client.NoticeTreeChanged:
				fmt.Fprintf(os.Stderr, "redrop: %s changed while publishing; trying again once it settles: %v\n", path, n.Err)
			case client.NoticeEmptyTree:
				fmt.Fprintf(os.Stderr, "redrop: %s has no files to publish; waiting for files\n", path)
			case client.NoticeLiveOn:
				fmt.Fprintln(os.Stderr, "live reload on: open viewer pages reload on each new version")
			case client.NoticeLiveError:
				fmt.Fprintf(os.Stderr, "redrop: live reload: renewing failed, retrying: %v\n", n.Err)
			case client.NoticeLiveOff:
				fmt.Fprintf(os.Stderr, "redrop: live reload off: %v\n", n.Err)
			default:
				fmt.Fprintf(os.Stderr, "redrop: watch notice %s: %v\n", n.Kind, n.Err)
			}
		},
		// Announce only once the watches are registered and the initial
		// digest is seeded, so subsequent changes are guaranteed to be seen.
		OnReady: func() {
			out.Lock()
			defer out.Unlock()
			if !o.json {
				fmt.Fprintf(os.Stderr, "watching %s -> %s (Ctrl-C to stop)\n", path, id)
			}
		},
	}
}
