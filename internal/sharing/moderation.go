package sharing

import (
	"context"
	"strings"

	"github.com/mrRedSun/redrop/internal/apperr"
	"github.com/mrRedSun/redrop/internal/store"
)

// Moderation is the administrators' view of sharing. It acts on any user's
// artifact but only ever returns AdminArtifact, which cannot carry the secret
// link, and it never exposes content (DESIGN.md: "Admin privacy"). Admin
// transports hold a *Moderation instead of the owner *Service, so nothing an
// admin handler can reach returns a link.
type Moderation struct{ s *Service }

// Moderation returns the admin-facing port of the service.
func (s *Service) Moderation() *Moderation { return &Moderation{s: s} }

// List returns every artifact's metadata.
func (m *Moderation) List(ctx context.Context, query, status string) ([]AdminArtifact, error) {
	rows, err := m.s.list(ctx, store.ListFilter{Query: strings.TrimSpace(query)}, status)
	if err != nil {
		return nil, err
	}
	out := make([]AdminArtifact, 0, len(rows))
	for _, a := range rows {
		out = append(out, m.s.adminView(a))
	}
	return out, nil
}

// SetRevoked sets or clears an administrator's revocation of any artifact.
// It is stored apart from the owner's own revocation: the owner cannot clear
// it, and clearing it leaves an owner's revocation in place. Every change
// writes an audit row, so a later restore is visible in the reports that
// led to the revocation.
func (m *Moderation) SetRevoked(ctx context.Context, admin, id string, revoked bool) (AdminArtifact, error) {
	if err := m.s.db.Artifacts().UpdateArtifact(ctx, id, store.ArtifactUpdate{AdminRevoked: &revoked}); err != nil {
		return AdminArtifact{}, mapStore(err)
	}
	m.s.changed(id)
	a, err := m.s.db.Artifacts().ArtifactByID(ctx, id)
	if err != nil {
		return AdminArtifact{}, mapStore(err)
	}
	action := "artifact.revoke"
	detail := "revoked the artifact"
	if !revoked {
		action, detail = "artifact.restore", "restored the artifact"
	}
	if err := m.s.db.Reports().WriteAudit(ctx, store.AuditEntry{Actor: admin, Action: action, ArtifactID: id, UserID: a.UserID, Detail: detail}); err != nil {
		return AdminArtifact{}, apperr.Internal(err)
	}
	m.s.log.Info("admin changed artifact", "admin", admin, "id", id, "owner", a.OwnerUsername, "revoked", revoked)
	m.s.syncTunnel(ctx, id)
	return m.s.adminView(a), nil
}

// Delete deletes any artifact and all its versions.
func (m *Moderation) Delete(ctx context.Context, admin, id string) error {
	if err := m.s.db.Artifacts().DeleteArtifact(ctx, id); err != nil {
		return mapStore(err)
	}
	m.s.log.Info("admin deleted artifact", "admin", admin, "id", id)
	m.s.deleted(id)
	return nil
}

// Stats summarizes server usage. StoredBytes comes from the blob store's
// running total (blob.Store.Usage), so the request never walks the store
// unless no measurement is recent.
func (m *Moderation) Stats(ctx context.Context) (Stats, error) {
	st, err := m.s.db.Stats(ctx)
	if err != nil {
		return Stats{}, apperr.Internal(err)
	}
	stored, err := m.s.blobs.Usage()
	if err != nil {
		return Stats{}, apperr.Internal(err)
	}
	return Stats{Users: st.Users, Artifacts: st.Artifacts, Active: st.Active, LogicalBytes: st.LogicalBytes,
		StoredBytes: stored, StagedBytes: st.StagedBytes, ReservedBytes: st.ReservedBytes, MaxTotalBytes: m.s.cfg.Storage.MaxTotalBytes, MaxVersionBytes: m.s.cfg.Storage.MaxVersionBytes}, nil
}
