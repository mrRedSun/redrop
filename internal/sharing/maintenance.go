package sharing

import (
	"context"
	"os"
	"time"

	"github.com/mrRedSun/redrop/internal/store"
)

const (
	viewRetention   = 180 * 24 * time.Hour
	blobGraceAge    = time.Hour     // protects blobs written by in-flight publishes
	tmpRetention    = 6 * time.Hour // abandoned temp files
	orphanUploadAge = time.Hour
)

// Sweep purges expired or used-up artifacts, expired uploads, and old logs.
func (s *Maintenance) Sweep(ctx context.Context) {
	select {
	case s.publication <- struct{}{}:
		defer func() { <-s.publication }()
	case <-ctx.Done():
		return
	}
	if ids, err := s.db.Artifacts().PurgeArtifacts(ctx, s.cfg.Expiry.ExpiredRetention, s.cfg.Views.WindowLimited); err != nil {
		s.log.Error("purge artifacts", "error", err)
	} else if len(ids) > 0 {
		s.log.Info("purged expired or used-up artifacts", "count", len(ids))
		for _, id := range ids {
			s.deleted(id)
		}
	}
	if expired, err := s.db.Uploads().ExpiredUploads(ctx); err != nil {
		s.log.Error("expired uploads", "error", err)
	} else if len(expired) > 0 {
		s.releaseExpiredUploads(ctx, expired)
	}
	if err := s.db.Cleanup(ctx, viewRetention); err != nil {
		s.log.Error("cleanup", "error", err)
	}
	s.live.prune()
}

// releaseExpiredUploads removes expired uploads and their reservations. Only
// an upload with unpacked bytes (a crashed or failed rollback) may have left
// blobs behind; those are reclaimed by a full GC first, and kept while it
// fails. Uploads without unpacked bytes never wait for that GC.
func (s *Maintenance) releaseExpiredUploads(ctx context.Context, expired []store.ExpiredUpload) {
	needGC := false
	for _, u := range expired {
		needGC = needGC || u.Materialized != 0
	}
	reclaimed := false // a full GC succeeded in this sweep
	if needGC {
		refs, err := s.db.Artifacts().ReferencedBlobs(ctx)
		if err == nil {
			_, _, err = s.blobs.GC(refs, 0)
		}
		if err != nil {
			s.log.Error("expired upload blobs", "error", err)
		}
		reclaimed = err == nil
	}
	for _, u := range expired {
		if !s.claimUpload(u.ID) {
			continue // a chunk or publication is using it
		}
		if still, materialized, err := s.db.Uploads().UploadExpired(ctx, u.ID); err == nil && still && (materialized == 0 || reclaimed) {
			s.discardUpload(ctx, u.ID)
		}
		s.releaseUpload(u.ID)
	}
}

// CollectGarbage removes orphaned staging files and unreferenced blobs. It
// holds the publication slot only to read which blobs the database
// references; the sweep over the blob store runs without it, so a large
// store never makes publications wait for the walk.
//
// That is safe because of how the slot and the blob store work together:
// while the slot is held no publication is in flight, so every blob not in
// the snapshot is either garbage or written later by a publication that
// starts after the snapshot. Such a publication installs new blobs with a
// fresh modification time and refreshes the time of every blob it reuses
// (blob.Store.put), and the sweep re-reads the time right before removing
// (blob.Store.GCBefore). The cutoff is the snapshot time less blobGraceAge,
// so the sweep only removes blobs nothing wrote or reused since well before
// the snapshot.
func (s *Maintenance) CollectGarbage(ctx context.Context) {
	if ctx.Err() != nil {
		return
	}
	s.removeOrphanedStaging(ctx)
	s.blobs.CleanTmp(tmpRetention)
	refs, cutoff, ok := s.blobSnapshot(ctx)
	if !ok {
		return
	}
	if s.afterBlobSnapshot != nil {
		s.afterBlobSnapshot()
	}
	if n, freed, err := s.blobs.GCBefore(refs, cutoff); err != nil {
		s.log.Error("blob gc", "error", err)
	} else if n > 0 {
		s.log.Info("removed unreferenced blobs", "count", n, "bytes", freed)
	}
}

// blobSnapshot reads the referenced blobs while holding the publication
// slot, and returns them with the sweep's cutoff. It reports false when ctx
// ended first or the read failed (logged).
func (s *Maintenance) blobSnapshot(ctx context.Context) (map[string]struct{}, time.Time, bool) {
	select {
	case s.publication <- struct{}{}:
		defer func() { <-s.publication }()
	case <-ctx.Done():
		return nil, time.Time{}, false
	}
	taken := time.Now()
	refs, err := s.db.Artifacts().ReferencedBlobs(ctx)
	if err != nil {
		s.log.Error("blob gc", "error", err)
		return nil, time.Time{}, false
	}
	return refs, taken.Add(-blobGraceAge), true
}

// removeOrphanedStaging removes staged upload files whose upload is gone.
// Chunks write them without the publication slot, so it needs none either.
func (s *Maintenance) removeOrphanedStaging(ctx context.Context) {
	entries, err := os.ReadDir(s.uploadDir)
	if err != nil {
		return
	}
	for _, e := range entries {
		info, err := e.Info()
		if err == nil && time.Since(info.ModTime()) > orphanUploadAge && !s.db.Uploads().UploadExists(ctx, e.Name()) {
			os.Remove(s.stagedPath(e.Name()))
		}
	}
}
