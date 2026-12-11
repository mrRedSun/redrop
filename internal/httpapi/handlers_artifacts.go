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

func (a *API) createUpload(c fuego.ContextWithBody[api.CreateUploadRequest]) (api.Upload, error) {
	body, err := authedBody(c)
	if err != nil {
		return api.Upload{}, err
	}
	u, err := a.sharing.CreateUpload(c.Context(), actorFrom(c.Context()), body.Size, sharing.UploadTarget{ArtifactID: body.ArtifactID, E2E: body.E2E})
	if err != nil {
		return api.Upload{}, err
	}
	return uploadDTO(u), nil
}

func (a *API) getUpload(c fuego.ContextNoBody) (api.Upload, error) {
	u, err := a.sharing.GetUpload(c.Context(), actorFrom(c.Context()), c.PathParam("id"))
	if err != nil {
		return api.Upload{}, err
	}
	return uploadDTO(u), nil
}

// putChunk streams a raw body, so it is a plain net/http handler.
func (a *API) putChunk(w http.ResponseWriter, r *http.Request) {
	offset, err := strconv.ParseInt(r.URL.Query().Get("offset"), 10, 64)
	if err != nil || offset < 0 {
		writeError(w, r, apperr.Invalid("offset query parameter is required"))
		return
	}
	u, err := a.sharing.AppendChunk(r.Context(), actorFrom(r.Context()), r.PathValue("id"), offset, r.Body)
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

func (a *API) listArtifacts(c fuego.ContextNoBody) (api.ArtifactList, error) {
	list, err := a.sharing.List(c.Context(), actorFrom(c.Context()), c.QueryParam("q"), c.QueryParam("status"))
	if err != nil {
		return api.ArtifactList{}, err
	}
	return api.ArtifactList{Items: mapItems(list, artifactDTO)}, nil
}

func (a *API) createArtifact(c fuego.ContextWithBody[api.CreateArtifactRequest]) (api.Artifact, error) {
	body, err := authedBody(c)
	if err != nil {
		return api.Artifact{}, err
	}
	m, err := a.sharing.Create(c.Context(), actorFrom(c.Context()), contentFromRequest(body.PublishRequest), settingsFromRequest(body))
	if err != nil {
		return api.Artifact{}, err
	}
	return artifactDTO(m), nil
}

// reserveArtifact mints an artifact ID for an end-to-end share, whose
// content is bound to the ID before it is uploaded.
func (a *API) reserveArtifact(c fuego.ContextNoBody) (api.ArtifactReservation, error) {
	return reservationDTO(a.sharing.Reserve(actorFrom(c.Context()))), nil
}

func (a *API) getArtifact(c fuego.ContextNoBody) (api.Artifact, error) {
	m, err := a.sharing.Get(c.Context(), actorFrom(c.Context()), c.PathParam("id"))
	if err != nil {
		return api.Artifact{}, err
	}
	return artifactDTO(m), nil
}

func (a *API) updateArtifact(c fuego.ContextWithBody[api.UpdateArtifactRequest]) (api.Artifact, error) {
	body, err := authedBody(c)
	if err != nil {
		return api.Artifact{}, err
	}
	m, err := a.sharing.Update(c.Context(), actorFrom(c.Context()), c.PathParam("id"), patchFromRequest(body))
	if err != nil {
		return api.Artifact{}, err
	}
	return artifactDTO(m), nil
}

func (a *API) deleteArtifact(c fuego.ContextNoBody) (api.OK, error) {
	err := a.sharing.Delete(c.Context(), actorFrom(c.Context()), c.PathParam("id"))
	return api.OK{OK: err == nil}, err
}

func (a *API) rotateArtifact(c fuego.ContextNoBody) (api.Artifact, error) {
	m, err := a.sharing.Rotate(c.Context(), actorFrom(c.Context()), c.PathParam("id"))
	if err != nil {
		return api.Artifact{}, err
	}
	return artifactDTO(m), nil
}

func (a *API) previewArtifact(c fuego.ContextNoBody) (api.PreviewLink, error) {
	p, err := a.sharing.Preview(c.Context(), actorFrom(c.Context()), c.PathParam("id"))
	if err != nil {
		return api.PreviewLink{}, err
	}
	return api.PreviewLink{URL: p.URL, ExpiresAt: p.ExpiresAt}, nil
}

func (a *API) listVersions(c fuego.ContextNoBody) (api.VersionList, error) {
	list, err := a.sharing.Versions(c.Context(), actorFrom(c.Context()), c.PathParam("id"))
	if err != nil {
		return api.VersionList{}, err
	}
	return api.VersionList{Items: mapItems(list, versionDTO)}, nil
}

func (a *API) createVersion(c fuego.ContextWithBody[api.PublishRequest]) (api.Artifact, error) {
	body, err := authedBody(c)
	if err != nil {
		return api.Artifact{}, err
	}
	m, err := a.sharing.AddVersion(c.Context(), actorFrom(c.Context()), c.PathParam("id"), contentFromRequest(body))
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

func (a *API) activateVersion(c fuego.ContextNoBody) (api.Artifact, error) {
	n, err := versionNumber(c)
	if err != nil {
		return api.Artifact{}, err
	}
	m, err := a.sharing.ActivateVersion(c.Context(), actorFrom(c.Context()), c.PathParam("id"), n)
	if err != nil {
		return api.Artifact{}, err
	}
	return artifactDTO(m), nil
}

func (a *API) deleteVersion(c fuego.ContextNoBody) (api.OK, error) {
	n, err := versionNumber(c)
	if err != nil {
		return api.OK{}, err
	}
	err = a.sharing.DeleteVersion(c.Context(), actorFrom(c.Context()), c.PathParam("id"), n)
	return api.OK{OK: err == nil}, err
}

func (a *API) listFiles(c fuego.ContextNoBody) (api.FileList, error) {
	version := 0
	if q := c.QueryParam("version"); q != "" {
		n, err := strconv.Atoi(q)
		if err != nil {
			return api.FileList{}, apperr.Invalid("invalid version")
		}
		version = n
	}
	files, err := a.sharing.Files(c.Context(), actorFrom(c.Context()), c.PathParam("id"), version)
	if err != nil {
		return api.FileList{}, err
	}
	return fileListDTO(files), nil
}

func (a *API) listViews(c fuego.ContextNoBody) (api.ViewList, error) {
	list, err := a.sharing.Views(c.Context(), actorFrom(c.Context()), c.PathParam("id"))
	if err != nil {
		return api.ViewList{}, err
	}
	return api.ViewList{Items: mapItems(list, viewDTO)}, nil
}

// --- viewer feedback ---

func (a *API) listFeedback(c fuego.ContextNoBody) (api.CommentList, error) {
	f := sharing.FeedbackFilter{Status: c.QueryParam("status")}
	if q := c.QueryParam("version"); q != "" {
		n, err := strconv.Atoi(q)
		if err != nil || n < 1 {
			return api.CommentList{}, apperr.Invalid("invalid version")
		}
		f.Version = n
	}
	list, err := a.sharing.Feedback(c.Context(), actorFrom(c.Context()), c.PathParam("id"), f)
	if err != nil {
		return api.CommentList{}, err
	}
	return api.CommentList{Items: mapItems(list, commentDTO)}, nil
}

func (a *API) resolveComment(c fuego.ContextWithBody[api.ResolveCommentRequest]) (api.Comment, error) {
	body, err := authedBody(c)
	if err != nil {
		return api.Comment{}, err
	}
	m, err := a.sharing.ResolveComment(c.Context(), actorFrom(c.Context()), c.PathParam("id"), c.PathParam("comment"), body.Resolved)
	if err != nil {
		return api.Comment{}, err
	}
	return commentDTO(m), nil
}

func (a *API) deleteComment(c fuego.ContextNoBody) (api.OK, error) {
	err := a.sharing.DeleteComment(c.Context(), actorFrom(c.Context()), c.PathParam("id"), c.PathParam("comment"))
	return api.OK{OK: err == nil}, err
}
