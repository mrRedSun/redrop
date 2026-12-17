package content

import (
	"context"
	"net/url"
	"strings"

	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/internal/store"
)

// The file page: redrop's own page for a file artifact (templates/file.html).
// The handler builds its data, reading what it previews; pages only render.

// fileActions are a file's raw and download links, and its code browser
// view when its files are open to browsing.
type fileActions struct{ Raw, Download, Browse string }

type fileData struct {
	Name, Type               string
	Size                     int64
	Actions                  fileActions
	Image, Video, Audio, PDF bool
	// Text is a text file's server-rendered preview, within the SSR budget of
	// the share-preview policy. It is nil for other types and when the file
	// could not be read: Open raw and Download remain either way.
	Text   *textPreview
	Info   *panelData // nil without the info button
	Notice versionNotice
}

// fileInput is what the file page shows.
type fileInput struct {
	File *store.File
	// Base is where the shown version's files are served ("" for the current
	// version).
	Base string
	// Browse is the file's code browser view, "" when its files are closed to
	// browsing; only a text file's page links it.
	Browse   string
	Info     *sharing.ViewerInfo // nil without the info button
	Feedback bool                // the panel holds the feedback form
	Report   string              // the report form for this page
}

// fileData builds the page of in.File, reading its preview when it is text.
func (h *ArtifactHandler) fileData(ctx context.Context, in fileInput) fileData {
	f := in.File
	raw := rawHref(f.Path, in.Base)
	ct := f.ContentType
	d := fileData{Name: f.Path, Type: strings.Split(ct, ";")[0], Actions: fileActions{Raw: raw, Download: downloadHref(raw)}, Size: f.Size}
	switch {
	case strings.HasPrefix(ct, "image/"):
		d.Image = true
	case strings.HasPrefix(ct, "video/"):
		d.Video = true
	case strings.HasPrefix(ct, "audio/"):
		d.Audio = true
	case strings.HasPrefix(ct, "application/pdf"):
		d.PDF = true
	case strings.HasPrefix(ct, "text/") || strings.HasPrefix(ct, "application/json") || strings.HasPrefix(ct, "application/xml"):
		// Only a text file has a code view worth offering; media, PDFs and
		// other binary files keep Open raw and Download.
		d.Actions.Browse = in.Browse
		if r, err := h.sharing.PreviewText(ctx, f); err == nil {
			preview := newTextPreview(r, raw)
			d.Text = &preview
		}
	}
	if in.Info != nil {
		// The file page lives at "/" only; its version links point there.
		panel := panelFor(*in.Info, &url.URL{Path: "/"})
		panel.Feedback, panel.Report = in.Feedback, in.Report
		d.Info = &panel
		d.Notice = noticeFor(*in.Info, "/")
	}
	return d
}
