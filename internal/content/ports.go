package content

import (
	"context"
	"os"
	"time"

	"github.com/mrRedSun/redrop/internal/review"
	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/internal/store"
)

// The content transport's ports: what it uses of the sharing service, one
// narrow interface per capability, each satisfied by its sharing
// sub-service (New picks them). The transport never reaches an owner or
// administrator operation.

// linkAccess decides and records access to a link, and what its viewer
// frame shows (sharing.Access).
type linkAccess interface {
	Lookup(ctx context.Context, slug string) (*store.Artifact, error)
	Decide(a *store.Artifact, g sharing.Grants, now time.Time) sharing.Decision
	RecordView(ctx context.Context, a *store.Artifact, v sharing.Visitor, seen string) *sharing.Grant
	Seen(a *store.Artifact, seen string) bool
	RecordGateImpression(ctx context.Context, a *store.Artifact, v sharing.Visitor)
	Open(ctx context.Context, a *store.Artifact, v sharing.Visitor, password string) (*sharing.Grant, error)
	RedeemPreview(a *store.Artifact, token string) (*sharing.Grant, bool)
	Mode(a *store.Artifact, snap sharing.Snapshot) sharing.Mode
	DirectChoice(a *store.Artifact) *sharing.Grant
	Direct(a *store.Artifact, value string) bool
	InfoShown(a *store.Artifact) bool
	SelectVersion(ctx context.Context, a *store.Artifact, v int) (sharing.Snapshot, error)
	OldVersion(ctx context.Context, a *store.Artifact, v int) (sharing.Snapshot, error)
	ViewerInfo(ctx context.Context, a *store.Artifact, shown sharing.Snapshot) sharing.ViewerInfo
}

// fileReader resolves and reads stored files for viewers (sharing.Files).
type fileReader interface {
	ResolvePath(ctx context.Context, a *store.Artifact, snap sharing.Snapshot, urlPath string) sharing.Target
	BrowseOpen(ctx context.Context, a *store.Artifact, snap sharing.Snapshot) bool
	OpenBlob(f *store.File) (*os.File, error)
	ListDir(ctx context.Context, snap sharing.Snapshot, dir string) (entries []sharing.DirEntry, more bool)
	ListDirPage(ctx context.Context, snap sharing.Snapshot, dir, cursor string) (sharing.DirectoryPage, error)
	PreviewFile(ctx context.Context, snap sharing.Snapshot, p string) (*store.File, error)
	ReadmeFile(ctx context.Context, snap sharing.Snapshot, dir string) (*store.File, error)
	MarkdownImages(ctx context.Context, snap sharing.Snapshot) ([]string, error)
	OldVersionsOpen(a *store.Artifact) bool
	PreviewText(ctx context.Context, f *store.File) (sharing.TextPreviewResult, error)
	StreamSourceText(ctx context.Context, f *store.File, emit func(string) error) (sharing.PreviewSummary, error)
	E2EObject(ctx context.Context, snap sharing.Snapshot, name string) *store.File
}

// viewerFeedback takes viewer comments (sharing.Feedback).
type viewerFeedback interface {
	FeedbackOpen(a *store.Artifact) bool
	PostFeedback(ctx context.Context, a *store.Artifact, p sharing.FeedbackPost) error
}

// reviewRoom is the reviewer side of review rounds (sharing.Reviews).
type reviewRoom interface {
	ReviewMember(ctx context.Context, snap sharing.Snapshot, name string) *store.File
	ReviewGuide(ctx context.Context, snap sharing.Snapshot) (*review.Checked, error)
	ReviewState(ctx context.Context, a *store.Artifact, version int) (sharing.ReviewRoundState, error)
	AppendReview(ctx context.Context, a *store.Artifact, req review.AppendRequest) (_ sharing.CommittedReviewEvent, replayed bool, _ error)
}

// liveReload opens live reload streams (sharing.Live).
type liveReload interface {
	Enabled(a *store.Artifact) bool
	OpenLiveStream(a *store.Artifact, client string) (*sharing.LiveStream, error)
}
