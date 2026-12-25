package main

import (
	"errors"
	"fmt"

	"github.com/spf13/cobra"

	"github.com/mrRedSun/redrop/internal/client"
	"github.com/mrRedSun/redrop/pkg/api"
)

func shareCmd(o *rootOpts) *cobra.Command {
	var cf contentFlags
	var vf viewerFlags
	af := newAccessFlags(accessCaps{Password: true, Once: true, MaxViews: true})
	var title string
	var quiet, e2e bool
	cmd := &cobra.Command{
		Use:     "share PATH",
		Aliases: []string{"push", "put"},
		Short:   "Share a file, HTML page, or folder and print its link",
		Long: `Upload PATH and print a private link.

What gets shared depends on PATH (override with --as):
  *.md             styled Markdown document plus downloadable original
  *.html / *.htm   rendered as a web page (inline JS/CSS and CDN scripts work)
  a directory      a bundle: a static site served from its index.html, or a
                   browsable file listing when there is no index.html
  anything else    a file page with an inline preview (images, video, audio,
                   PDF, text) and a download button
  -                read stdin; requires --name to pick the kind and file name

Use --as bundle with a .zip or .tar.gz to publish an archived site.
Markdown renders locally before upload. --render markdown forces rendering for
other extensions; --render none or --as file keeps the raw file. A directory
with --render markdown --entry docs/notes.md keeps relative images and links.
Raw HTML is escaped as text. HTTP/HTTPS and mailto links permit deliberate
navigation with no opener/referrer; images stay local-only. Missing local assets
in single-file uploads produce a warning. Documents have no hosting-specific
branding, policy meta tags, or download queries.
Markdown sources are limited to 8 MiB. Archives are not rendered: unpack first.

Access control (combine freely):
  --ttl 2d                 expire after 2 days ("never" if the server allows)
  --password-generate      random password, printed with the link
  --password-file FILE     password from a file ("-" reads stdin)
  --once / --max-views N   link stops working after N opens; viewers click
                           "Open" first, so chat link previews don't use it up

Shared pages get a small "i" button with the title, version history,
expiry, remaining views and size; HTML opens in redrop's viewer with the
artifact untouched in a frame. --no-info serves pages directly instead;
--old-versions lets viewers open earlier versions. curl, scripts and very
old browsers (no Fetch Metadata) always get the artifact directly. Inside an
older version, a root-absolute link (/x.html) leads to the current version.
--feedback lets viewers leave comments from the info panel, optionally
quoting selected text; only you read them, with "redrop feedback ID".

"Browse files" shows a bundle's file names, source and README files. A
single file and a folder without a start page always have it: their names
are listed anyway. A site (a bundle with an index.html or --entry page)
keeps it off, so files its pages never link to (source maps, backups,
.env) can't be found; --browse-files opens it for every version.

--e2e encrypts everything on this machine before upload. The key goes in
the link after #k= (https://<server>/e/<slug>#k=…), which browsers
never send to a server: the server stores only ciphertext. This intake page
on the app origin needs an Open click and pop-ups allowed to hand the key
to the artifact's origin as a non-extractable CryptoKey. The link is the
secret, and a lost link means lost content (this machine keeps a copy
of the key for "update" and "watch"). Viewing needs HTTPS. Passwords,
expiry and view limits still work; SPA fallback, file listings and the
dashboard preview don't. See "redrop guide".

The link is printed on the first line; it is the only way in, so share it
deliberately. Use "redrop update ID PATH" to publish changes to the same link.`,
		Example: `  redrop share report.html
  redrop share ./dist --spa --ttl 30d --title "Dashboard prototype"
  redrop share data.csv --once
  redrop share notes.md --password-generate --ttl 12h
  redrop share notes.md --render none
  redrop share ./report --render markdown --entry docs/notes.md
  echo '<h1>Hello</h1>' | redrop share - --name hello.html
  redrop share site.zip --as bundle
  redrop share report.html --json | jq -r .url
  redrop share slides.html --no-info`,
		Args: cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			c, err := o.newClient()
			if err != nil {
				return err
			}
			src, err := cf.source(args[0])
			if err != nil {
				return err
			}
			vs, err := vf.values()
			if err != nil {
				return err
			}
			access, err := af.Resolve(args[0] == "-")
			if err != nil {
				return err
			}
			extra := map[string]string{}
			if access.Generated != "" {
				extra["password"] = access.Generated
			}
			opts := client.PublishOptions{Title: title, TTL: deref(access.TTL), Password: deref(access.Password), MaxViews: deref(access.MaxViews), InfoButton: vs.Info,
				OldVersions: isOn(vs.OldVersions), Feedback: isOn(vs.Feedback), BrowseFiles: isOn(vs.BrowseFiles)}
			var a *api.Artifact
			if e2e {
				// The key is saved before anything is uploaded.
				var key client.E2EKey
				a, key, err = c.ShareE2E(cmd.Context(), src, opts, func(id string, key client.E2EKey) error {
					if err := o.keys().Save(c.BaseURL, id, key); err != nil {
						return fmt.Errorf("could not save the key in %s, so nothing was uploaded: %w", o.keys().Path(), err)
					}
					return nil
				}, o.progressFn())
				if err != nil {
					return mapErr(err)
				}
				a.URL = client.E2ELink(a.E2ELink, key)
				e2eNotice(o.keys().Path())
			} else if a, err = c.Share(cmd.Context(), src, opts, o.progressFn()); err != nil {
				return mapErr(err)
			}
			warnFeedbackClosed(a, vs.Info, vs.Feedback)
			if quiet && !o.json {
				fmt.Println(a.URL)
				if p, ok := extra["password"]; ok {
					fmt.Println(p)
				}
				return nil
			}
			return o.printArtifact(a, extra)
		},
	}
	cf.register(cmd)
	vf.register(cmd)
	af.register(cmd)
	f := cmd.Flags()
	f.StringVarP(&title, "title", "t", "", "title shown in the dashboard and the info button (default: the page <title> or file name)")
	f.BoolVarP(&quiet, "quiet", "q", false, "print only the URL (and generated password)")
	f.BoolVar(&e2e, "e2e", false, e2eFlagHelp)
	return cmd
}

func updateCmd(o *rootOpts) *cobra.Command {
	var cf contentFlags
	var vf viewerFlags
	var e2e bool
	cmd := &cobra.Command{
		Use:   "update ID|URL|- PATH",
		Short: "Publish a new version of an artifact at the same link",
		Long: `Upload PATH as a new version of an existing artifact. The link, expiry,
password, and view limit stay the same; previous versions are kept and can be
restored with "redrop rollback". --info / --no-info, --old-versions /
--no-old-versions, --feedback / --no-feedback and --browse-files /
--no-browse-files also change those viewer settings; they are saved before
the upload.

An end-to-end encrypted artifact's new version is always encrypted with its
key, from this machine's key store or the artifact's full link, so the link
keeps working; without a key, nothing is uploaded and update exits 2.
--e2e insists that the artifact is encrypted. Pass "-" as ID|URL to read
the full link from stdin, which keeps its key out of shell history and
process lists.`,
		Example: `  redrop update k2j4m9qx7d4a report.html --note "fixed totals"
  redrop update https://amber-otter-quilt-river.usercontent.example/ ./dist --spa
  redrop update - report.html < link.txt    # the full link, key included, on stdin`,
		Args: cobra.ExactArgs(2),
		RunE: func(cmd *cobra.Command, args []string) error {
			if args[0] == "-" && args[1] == "-" {
				return withCode(exitUsage, "stdin cannot provide both the link and the content")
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
			src, err := cf.source(args[1])
			if err != nil {
				return err
			}
			vs, err := vf.values()
			if err != nil {
				return err
			}
			// The settings are saved before the upload (see UpdateWithOptions).
			vo := vs.versionOptions()
			var key *client.E2EKey
			_, held, err := o.keys().HeldKey(c.BaseURL, ref, id)
			if err != nil {
				return mapErr(err)
			}
			if e2e || held || src.Reader != nil {
				// Stdin can be read only once, so for it the artifact is
				// checked before anything is prepared. With a key on this
				// machine, the encrypted path is the only one: the server
				// is not trusted to say the artifact is plaintext.
				if key, err = o.keys().VersionKey(cmd.Context(), c, ref, id, e2e); err != nil {
					return mapErr(err)
				}
			}
			var a *api.Artifact
			if key == nil {
				// A plaintext publish reads the artifact after preparing and
				// before uploading: an end-to-end encrypted artifact stops it
				// with nothing sent, and its key, if available, encrypts.
				a, err = c.UpdateWithOptions(cmd.Context(), id, src, vo, o.progressFn())
				if errors.Is(err, client.ErrEncryptedArtifact) && src.Reader == nil {
					if key, err = o.keys().VersionKey(cmd.Context(), c, ref, id, false); err != nil {
						return mapErr(err)
					}
					if key == nil {
						return withCode(exitGeneral, "artifact %s changed while publishing; try again", id)
					}
				}
			}
			if key != nil {
				a, err = c.UpdateE2E(cmd.Context(), id, *key, src, vo, o.progressFn())
			}
			if err != nil {
				return mapErr(err)
			}
			warnFeedbackClosed(a, vs.Info, vs.Feedback)
			return o.printArtifact(a, nil)
		},
	}
	cf.register(cmd)
	vf.register(cmd)
	cmd.Flags().BoolVar(&e2e, "e2e", false, e2eVersionFlagHelp)
	return cmd
}
