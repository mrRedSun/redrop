package httpapi

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/go-fuego/fuego"

	"github.com/mrRedSun/redrop/internal/apperr"
	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/pkg/api"
)

// --- uploads ---

func (h uploadAPI) createUpload(c fuego.ContextWithBody[api.CreateUploadRequest]) (api.Upload, error) {
	body, err := authedBody(c)
	if err != nil {
		return api.Upload{}, err
	}
	u, err := h.uploads.CreateUpload(c.Context(), actorFrom(c.Context()), body.Size, sharing.UploadTarget{ArtifactID: body.ArtifactID, E2E: body.E2E})
	if err != nil {
		return api.Upload{}, err
	}
	return uploadDTO(u), nil
}

func (h uploadAPI) getUpload(c fuego.ContextNoBody) (api.Upload, error) {
	u, err := h.uploads.GetUpload(c.Context(), actorFrom(c.Context()), c.PathParam("id"))
	if err != nil {
		return api.Upload{}, err
	}
	return uploadDTO(u), nil
}

// putChunk streams a raw body, so it is a plain net/http handler.
func (h uploadAPI) putChunk(w http.ResponseWriter, r *http.Request) {
	offset, err := strconv.ParseInt(r.URL.Query().Get("offset"), 10, 64)
	if err != nil || offset < 0 {
		writeError(w, r, apperr.Invalid("offset query parameter is required"))
		return
	}
	u, err := h.uploads.AppendChunk(r.Context(), actorFrom(r.Context()), r.PathValue("id"), offset, r.Body)
	if err != nil {
		var mismatch *sharing.OffsetMismatchError
		if errors.As(err, &mismatch) {
			w.Header().Set("Upload-Offset", strconv.FormatInt(mismatch.Received, 10))
		}
		writeError(w, r, err)
		return
	}
	fuego.SendJSON(w, r, uploadDTO(u))
}

// --- artifacts ---

func (h ownerAPI) listArtifacts(c fuego.ContextNoBody) (api.ArtifactList, error) {
	list, err := h.artifacts.List(c.Context(), actorFrom(c.Context()), c.QueryParam("q"), c.QueryParam("status"))
	if err != nil {
		return api.ArtifactList{}, err
	}
	return api.ArtifactList{Items: mapItems(list, artifactDTO)}, nil
}

func (h ownerAPI) createArtifact(c fuego.ContextWithBody[api.CreateArtifactRequest]) (api.Artifact, error) {
	body, err := authedBody(c)
	if err != nil {
		return api.Artifact{}, err
	}
	m, err := h.artifacts.Create(c.Context(), actorFrom(c.Context()), contentFromRequest(body.PublishRequest), settingsFromRequest(body))
	if err != nil {
		return api.Artifact{}, err
	}
	return artifactDTO(m), nil
}

// reserveArtifact mints an artifact ID for an end-to-end share, whose
// content is bound to the ID before it is uploaded.
func (h ownerAPI) reserveArtifact(c fuego.ContextNoBody) (api.ArtifactReservation, error) {
	return reservationDTO(h.artifacts.Reserve(actorFrom(c.Context()))), nil
}

func (h ownerAPI) getArtifact(c fuego.ContextNoBody) (api.Artifact, error) {
	m, err := h.artifacts.Get(c.Context(), actorFrom(c.Context()), c.PathParam("id"))
	if err != nil {
		return api.Artifact{}, err
	}
	return artifactDTO(m), nil
}

func (h ownerAPI) updateArtifact(c fuego.ContextWithBody[api.UpdateArtifactRequest]) (api.Artifact, error) {
	body, err := authedBody(c)
	if err != nil {
		return api.Artifact{}, err
	}
	m, err := h.artifacts.Update(c.Context(), actorFrom(c.Context()), c.PathParam("id"), patchFromRequest(body))
	if err != nil {
		return api.Artifact{}, err
	}
	return artifactDTO(m), nil
}

func (h ownerAPI) deleteArtifact(c fuego.ContextNoBody) (api.OK, error) {
	err := h.artifacts.Delete(c.Context(), actorFrom(c.Context()), c.PathParam("id"))
	return api.OK{OK: err == nil}, err
}

func (h ownerAPI) rotateArtifact(c fuego.ContextNoBody) (api.Artifact, error) {
	m, err := h.artifacts.Rotate(c.Context(), actorFrom(c.Context()), c.PathParam("id"))
	if err != nil {
		return api.Artifact{}, err
	}
	return artifactDTO(m), nil
}

func (h ownerAPI) previewArtifact(c fuego.ContextNoBody) (api.PreviewLink, error) {
	p, err := h.artifacts.Preview(c.Context(), actorFrom(c.Context()), c.PathParam("id"))
	if err != nil {
		return api.PreviewLink{}, err
	}
	return api.PreviewLink{URL: p.URL, ExpiresAt: p.ExpiresAt}, nil
}

func (h ownerAPI) listVersions(c fuego.ContextNoBody) (api.VersionList, error) {
	list, err := h.artifacts.Versions(c.Context(), actorFrom(c.Context()), c.PathParam("id"))
	if err != nil {
		return api.VersionList{}, err
	}
	return api.VersionList{Items: mapItems(list, versionDTO)}, nil
}

func (h ownerAPI) createVersion(c fuego.ContextWithBody[api.PublishRequest]) (api.Artifact, error) {
	body, err := authedBody(c)
	if err != nil {
		return api.Artifact{}, err
	}
	m, err := h.artifacts.AddVersion(c.Context(), actorFrom(c.Context()), c.PathParam("id"), contentFromRequest(body))
	if err != nil {
		return api.Artifact{}, err
	}
	return artifactDTO(m), nil
}

func versionNumber(c fuego.ContextNoBody) (int, error) {
	n, err := strconv.Atoi(c.PathParam("number"))
	if err != nil || n < 1 {
		return 0, apperr.Invalid("invalid version number")
	}
	return n, nil
}

func (h ownerAPI) activateVersion(c fuego.ContextNoBody) (api.Artifact, error) {
	n, err := versionNumber(c)
	if err != nil {
		return api.Artifact{}, err
	}
	m, err := h.artifacts.ActivateVersion(c.Context(), actorFrom(c.Context()), c.PathParam("id"), n)
	if err != nil {
		return api.Artifact{}, err
	}
	return artifactDTO(m), nil
}

func (h ownerAPI) deleteVersion(c fuego.ContextNoBody) (api.OK, error) {
	n, err := versionNumber(c)
	if err != nil {
		return api.OK{}, err
	}
	err = h.artifacts.DeleteVersion(c.Context(), actorFrom(c.Context()), c.PathParam("id"), n)
	return api.OK{OK: err == nil}, err
}

func (h ownerAPI) listFiles(c fuego.ContextNoBody) (api.FileList, error) {
	version := 0
	if q := c.QueryParam("version"); q != "" {
		n, err := strconv.Atoi(q)
		if err != nil {
			return api.FileList{}, apperr.Invalid("invalid version")
		}
		version = n
	}
	files, err := h.artifacts.Files(c.Context(), actorFrom(c.Context()), c.PathParam("id"), version)
	if err != nil {
		return api.FileList{}, err
	}
	return fileListDTO(files), nil
}

func (h ownerAPI) listViews(c fuego.ContextNoBody) (api.ViewList, error) {
	list, err := h.artifacts.Views(c.Context(), actorFrom(c.Context()), c.PathParam("id"))
	if err != nil {
		return api.ViewList{}, err
	}
	return api.ViewList{Items: mapItems(list, viewDTO)}, nil
}

// --- viewer feedback ---

func (h ownerAPI) listFeedback(c fuego.ContextNoBody) (api.CommentList, error) {
	f := sharing.FeedbackFilter{Status: c.QueryParam("status")}
	if q := c.QueryParam("version"); q != "" {
		n, err := strconv.Atoi(q)
		if err != nil || n < 1 {
			return api.CommentList{}, apperr.Invalid("invalid version")
		}
		f.Version = n
	}
	list, err := h.feedback.List(c.Context(), actorFrom(c.Context()), c.PathParam("id"), f)
	if err != nil {
		return api.CommentList{}, err
	}
	return api.CommentList{Items: mapItems(list, commentDTO)}, nil
}

func (h ownerAPI) resolveComment(c fuego.ContextWithBody[api.ResolveCommentRequest]) (api.Comment, error) {
	body, err := authedBody(c)
	if err != nil {
		return api.Comment{}, err
	}
	m, err := h.feedback.ResolveComment(c.Context(), actorFrom(c.Context()), c.PathParam("id"), c.PathParam("comment"), body.Resolved)
	if err != nil {
		return api.Comment{}, err
	}
	return commentDTO(m), nil
}

func (h ownerAPI) deleteComment(c fuego.ContextNoBody) (api.OK, error) {
	err := h.feedback.DeleteComment(c.Context(), actorFrom(c.Context()), c.PathParam("id"), c.PathParam("comment"))
	return api.OK{OK: err == nil}, err
}
