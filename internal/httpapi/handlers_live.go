package httpapi

import (
	"github.com/go-fuego/fuego"

	"github.com/mrRedSun/redrop/pkg/api"
)

// Live reload leases (DESIGN.md "Live reload"), held by `redrop watch`.

func (h liveAPI) holdLive(c fuego.ContextNoBody) (api.LiveLease, error) {
	l, err := h.live.HoldLive(c.Context(), actorFrom(c.Context()), c.PathParam("id"), c.PathParam("session"))
	if err != nil {
		return api.LiveLease{}, err
	}
	return liveLeaseDTO(l), nil
}

func (h liveAPI) releaseLive(c fuego.ContextNoBody) (api.OK, error) {
	err := h.live.ReleaseLive(c.Context(), actorFrom(c.Context()), c.PathParam("id"), c.PathParam("session"))
	return api.OK{OK: err == nil}, err
}
