package httpapi

import (
	"time"

	"github.com/mrRedSun/redrop/internal/accounts"
	"github.com/mrRedSun/redrop/internal/domain"
	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/pkg/api"
)

// Pure mappings between service results and wire types. No policy lives
// here: status, links, and privacy are decided by the services, and this file
// must not import internal/store (internal/boundary checks the package).

func artifactMetaDTO(m sharing.ArtifactMeta) api.Artifact {
	return api.Artifact{
		ID: m.ID, Title: m.Title, Kind: string(m.Kind), Status: string(m.Status),
		Size: m.Size, TotalSize: m.TotalSize, Files: m.Files, Version: m.Version, Versions: m.Versions,
		HasPassword: m.HasPassword, MaxViews: m.MaxViews, Views: m.Views, Previews: m.Previews,
		LastViewedAt: m.LastViewedAt, CreatedAt: m.CreatedAt, UpdatedAt: m.UpdatedAt, ExpiresAt: m.ExpiresAt,
		PurgeAt: m.PurgeAt, TokenName: m.TokenName, InfoButton: m.InfoButton,
		OldVersions: m.OldVersions, Feedback: m.Feedback, BrowseFiles: m.BrowseFiles, RevokedByAdmin: m.RevokedByAdmin, E2E: m.E2E, Online: m.Online,
	}
}

// tunnelDTO has no link to copy: sharing.AdminTunnel carries none.
func tunnelDTO(t sharing.AdminTunnel) api.Tunnel {
	return api.Tunnel{ID: t.ID, Title: t.Title, OwnerUsername: t.OwnerUsername, TokenName: t.TokenName,
		ConnectedAt: t.ConnectedAt, Streams: t.Streams, BytesThisHour: t.BytesThisHour}
}

func artifactDTO(a sharing.Artifact) api.Artifact {
	out := artifactMetaDTO(a.ArtifactMeta)
	out.E2EKeyCheck, out.NextVersion = a.E2EKeyCheck, a.NextVersion
	out.URL, out.E2ELink = a.URL, a.E2ELink
	return out
}

// adminArtifactDTO has no link to copy: sharing.AdminArtifact carries none.
func adminArtifactDTO(a sharing.AdminArtifact) api.Artifact {
	out := artifactMetaDTO(a.ArtifactMeta)
	out.OwnerUsername = a.OwnerUsername
	return out
}

func mapItems[T, U any](in []T, f func(T) U) []U {
	out := make([]U, 0, len(in))
	for _, v := range in {
		out = append(out, f(v))
	}
	return out
}

func versionDTO(v sharing.Version) api.Version {
	return api.Version{Number: v.Number, Kind: string(v.Kind), Size: v.Size, Files: v.Files, Entry: v.Entry, SPA: v.SPA,
		Note: v.Note, NotePublic: v.NotePublic, CreatedAt: v.CreatedAt, TokenName: v.TokenName, Current: v.Current, E2E: v.E2E}
}

func fileListDTO(f sharing.FileList) api.FileList {
	return api.FileList{Version: f.Version, Items: mapItems(f.Items, func(e sharing.FileEntry) api.FileEntry {
		return api.FileEntry{Path: e.Path, Size: e.Size, ContentType: e.ContentType}
	})}
}

func viewDTO(v sharing.View) api.View {
	return api.View{At: v.At, Outcome: v.Outcome, Country: v.Country, Client: v.Client}
}

func commentDTO(c sharing.Comment) api.Comment {
	out := api.Comment{ID: c.ID, Version: c.Version, Page: c.Page, Body: c.Body, Name: c.Name, CreatedAt: c.CreatedAt, ResolvedAt: c.ResolvedAt}
	if q := c.Quote; q != nil {
		out.Quote = &api.TextQuote{Exact: q.Exact, Prefix: q.Prefix, Suffix: q.Suffix}
	}
	return out
}

func uploadDTO(u *sharing.Upload) api.Upload {
	return api.Upload{ID: u.ID, Size: u.Size, Received: u.Received, ChunkSize: u.ChunkSize, ExpiresAt: u.ExpiresAt}
}

func statsDTO(s sharing.Stats) api.Stats {
	return api.Stats{Users: s.Users, Artifacts: s.Artifacts, ActiveArtifacts: s.Active, LogicalBytes: s.LogicalBytes,
		StoredBytes: s.StoredBytes, StagedBytes: s.StagedBytes, ReservedBytes: s.ReservedBytes, MaxTotalBytes: s.MaxTotalBytes, MaxVersionBytes: s.MaxVersionBytes}
}

func userDTO(u accounts.User) api.User {
	return api.User{
		ID: u.ID, Username: u.Username, DisplayName: u.DisplayName, Role: u.Role,
		QuotaBytes: u.QuotaBytes, UsedBytes: u.UsedBytes, TOTPEnabled: u.TOTPEnabled,
		Disabled: u.Disabled, CreatedAt: u.CreatedAt, Artifacts: u.Artifacts,
	}
}

func meDTO(m accounts.Me) api.Me {
	return api.Me{User: userDTO(m.User), AuthMethod: m.AuthMethod, TokenName: m.TokenName, CanAdmin: m.CanAdmin}
}

func tokenDTO(t accounts.Token) api.Token {
	return api.Token{ID: t.ID, Name: t.Name, Prefix: t.Prefix, CreatedAt: t.CreatedAt, LastUsedAt: t.LastUsedAt, ExpiresAt: t.ExpiresAt, Artifacts: t.Artifacts}
}

func identityDTO(i accounts.Identity) api.Identity {
	return api.Identity{ID: i.ID, Provider: i.Provider, Label: i.Label, Email: i.Email, CreatedAt: i.CreatedAt}
}

func inviteDTO(o accounts.Invite) api.Invite {
	return api.Invite{ID: o.ID, Note: o.Note, Role: o.Role, QuotaBytes: o.QuotaBytes, CreatedAt: o.CreatedAt, ExpiresAt: o.ExpiresAt, UsedAt: o.UsedAt, UsedBy: o.UsedBy,
		Email: o.Email, EmailStatus: string(o.EmailStatus), EmailError: o.EmailError, EmailAt: o.EmailSentAt}
}

func providersDTO(ps []accounts.Provider) []api.AuthProvider {
	return mapItems(ps, func(p accounts.Provider) api.AuthProvider { return api.AuthProvider{ID: p.ID, Label: p.Label} })
}

// --- requests ---

func contentFromRequest(p api.PublishRequest) sharing.Content {
	c := sharing.Content{UploadID: p.UploadID, SHA256: p.SHA256, Kind: domain.Kind(p.Kind), Filename: p.Filename, Entry: p.Entry, SPA: p.SPA, Note: p.Note}
	if p.Review != nil {
		c.Review = &sharing.ReviewGuard{ExpectCurrent: p.Review.ExpectedCurrentVersion, Supersede: p.Review.Supersede}
	}
	if p.E2E != nil {
		c.E2E = &sharing.E2EContent{KeyCheck: p.E2E.KeyCheck, Version: p.E2E.Version, Reservation: p.E2E.Reservation}
	}
	return c
}

func reservationDTO(r sharing.Reservation) api.ArtifactReservation {
	return api.ArtifactReservation{ID: r.ID, Token: r.Token, ExpiresAt: r.ExpiresAt}
}

func settingsFromRequest(r api.CreateArtifactRequest) sharing.Settings {
	return sharing.Settings{Title: r.Title, TTL: r.TTL, Password: r.Password, MaxViews: r.MaxViews, InfoButton: r.InfoButton, OldVersions: r.OldVersions, Feedback: r.Feedback, BrowseFiles: r.BrowseFiles}
}

func patchFromRequest(r api.UpdateArtifactRequest) sharing.Patch {
	return sharing.Patch{Title: r.Title, TTL: r.TTL, Password: r.Password, MaxViews: r.MaxViews, ResetViews: r.ResetViews, Revoked: r.Revoked, SPA: r.SPA, InfoButton: r.InfoButton, OldVersions: r.OldVersions, Feedback: r.Feedback, BrowseFiles: r.BrowseFiles}
}

func userPatchFromRequest(r api.AdminUpdateUserRequest) accounts.UserPatch {
	return accounts.UserPatch{QuotaBytes: r.QuotaBytes, Disabled: r.Disabled, Role: r.Role, DisplayName: r.DisplayName}
}

func inviteFromRequest(r api.CreateInviteRequest) accounts.InviteRequest {
	return accounts.InviteRequest{Note: r.Note, Role: r.Role, QuotaBytes: r.QuotaBytes, TTL: r.TTL, Email: r.Email}
}

func reportDTO(r sharing.AdminReport) api.Report {
	out := api.Report{ID: r.ID, Source: string(r.Source), Category: string(r.Category), Details: r.Details, Contact: r.Contact, ReportedURL: r.ReportedURL,
		Version: r.Version, Status: string(r.Status), CreatedAt: r.CreatedAt, ClosedAt: r.ClosedAt, ClosedBy: r.ClosedBy,
		ArtifactID: r.ArtifactID, OwnerUsername: r.OwnerUsername, OwnerSuspended: r.OwnerSuspended,
		History: mapItems(r.History, func(e sharing.AuditEntry) api.ReportAction {
			return api.ReportAction{At: e.At, Actor: e.Actor, Action: e.Action, Detail: e.Detail}
		})}
	if r.Artifact != nil {
		a := adminArtifactDTO(*r.Artifact)
		out.Artifact = &a
	}
	return out
}

func reportFromRequest(r api.ReportRequest) sharing.ReportInput {
	return sharing.ReportInput{URL: r.URL, Category: domain.ReportCategory(r.Category), Details: r.Details, Contact: r.Contact}
}

func liveLeaseDTO(l sharing.LiveLease) api.LiveLease {
	return api.LiveLease{ExpiresAt: l.ExpiresAt, RenewAfterSeconds: int(l.RenewAfter / time.Second)}
}
