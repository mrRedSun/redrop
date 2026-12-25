package httpapi

import (
	"context"
	"io"

	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/internal/tunnel"
)

// The JSON API's sharing ports: one narrow interface per handler set, each
// satisfied by a sharing sub-service (New picks them). A handler set holds
// only its ports, so an owner route cannot reach an administrator operation
// or the other way round (adminAPI).

// ownerArtifacts is an owner's artifacts and versions (sharing.Artifacts).
type ownerArtifacts interface {
	List(ctx context.Context, actor sharing.Actor, query, status string) ([]sharing.Artifact, error)
	Create(ctx context.Context, actor sharing.Actor, c sharing.Content, set sharing.Settings) (sharing.Artifact, error)
	Reserve(actor sharing.Actor) sharing.Reservation
	Get(ctx context.Context, actor sharing.Actor, id string) (sharing.Artifact, error)
	Update(ctx context.Context, actor sharing.Actor, id string, p sharing.Patch) (sharing.Artifact, error)
	Delete(ctx context.Context, actor sharing.Actor, id string) error
	Rotate(ctx context.Context, actor sharing.Actor, id string) (sharing.Artifact, error)
	Preview(ctx context.Context, actor sharing.Actor, id string) (sharing.PreviewLink, error)
	Versions(ctx context.Context, actor sharing.Actor, id string) ([]sharing.Version, error)
	AddVersion(ctx context.Context, actor sharing.Actor, id string, c sharing.Content) (sharing.Artifact, error)
	ActivateVersion(ctx context.Context, actor sharing.Actor, id string, number int) (sharing.Artifact, error)
	DeleteVersion(ctx context.Context, actor sharing.Actor, id string, number int) error
	Files(ctx context.Context, actor sharing.Actor, id string, version int) (sharing.FileList, error)
	Views(ctx context.Context, actor sharing.Actor, id string) ([]sharing.View, error)
}

// ownerFeedback is the owner's side of viewer comments (sharing.Feedback).
type ownerFeedback interface {
	List(ctx context.Context, actor sharing.Actor, id string, f sharing.FeedbackFilter) ([]sharing.Comment, error)
	ResolveComment(ctx context.Context, actor sharing.Actor, id, commentID string, resolved bool) (sharing.Comment, error)
	DeleteComment(ctx context.Context, actor sharing.Actor, id, commentID string) error
}

// uploadService is the chunked upload protocol (sharing.Uploads).
type uploadService interface {
	CreateUpload(ctx context.Context, actor sharing.Actor, size int64, target sharing.UploadTarget) (*sharing.Upload, error)
	GetUpload(ctx context.Context, actor sharing.Actor, id string) (*sharing.Upload, error)
	AppendChunk(ctx context.Context, actor sharing.Actor, id string, offset int64, body io.Reader) (*sharing.Upload, error)
}

// ownerReviews is the owner's side of review rounds (sharing.Reviews).
type ownerReviews interface {
	ReviewStatus(ctx context.Context, actor sharing.Actor, id string, version int) (sharing.ReviewStatus, error)
	ReviewEvents(ctx context.Context, actor sharing.Actor, id string, q sharing.ReviewEventsQuery, stillAuthorized func(context.Context) error) (_ sharing.ReviewEventPage, err error)
	ReviewSummary(ctx context.Context, actor sharing.Actor, id string, version int, withResolved bool) (sharing.ReviewSummary, error)
	ResolveReviewComment(ctx context.Context, actor sharing.Actor, id string, version int, commentID string, resolved bool) (sharing.ReviewResolution, error)
}

// liveLeases are the watch command's live reload leases (sharing.Live).
type liveLeases interface {
	HoldLive(ctx context.Context, actor sharing.Actor, id, session string) (sharing.LiveLease, error)
	ReleaseLive(ctx context.Context, actor sharing.Actor, id, session string) error
}

// tunnelService creates tunnels and checks their connections (sharing.Tunnels).
type tunnelService interface {
	CreateTunnel(ctx context.Context, actor sharing.Actor, set sharing.TunnelSettings) (sharing.Artifact, error)
	TunnelOwner(ctx context.Context, actor sharing.Actor, id, client string) (tunnel.Owner, error)
}

// reportIntake takes abuse reports from the public form (sharing.Reports).
type reportIntake interface {
	SubmitReport(ctx context.Context, network string, in sharing.ReportInput) error
}

// ownerAPI serves an owner's artifact, version and comment routes.
type ownerAPI struct {
	artifacts ownerArtifacts
	feedback  ownerFeedback
}

// uploadAPI serves the upload routes.
type uploadAPI struct{ uploads uploadService }

// reviewAPI serves an owner's review routes.
type reviewAPI struct{ reviews ownerReviews }

// liveAPI serves the live reload lease routes.
type liveAPI struct{ live liveLeases }
