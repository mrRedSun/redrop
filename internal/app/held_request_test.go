package app

import (
	"bufio"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/mrRedSun/redrop/pkg/api"
)

// invitedAs creates an account with role through an invite and returns its
// session cookie and ID; the harness keeps the admin session.
func (h *harness) invitedAs(name, role string) (*http.Cookie, string) {
	h.t.Helper()
	r := h.do("POST", "/api/v1/admin/invites", api.CreateInviteRequest{Role: role}, true)
	expectStatus(h.t, r, 201, "invite")
	inv := decode[api.Invite](h.t, r)
	admin := h.session
	defer func() { h.session = admin }()
	h.session = nil
	r = h.do("POST", "/api/v1/invites/"+inv.URL[strings.LastIndex(inv.URL, "/")+1:]+"/accept", api.AcceptInviteRequest{Username: name, Password: "long-enough-password"}, true)
	expectStatus(h.t, r, 200, "accept")
	return cookieNamed(r, "redrop_session"), decode[api.Me](h.t, r).User.ID
}

// holdPatchMe sends PATCH /api/v1/me with the session's cookie and holds
// its body back until finish is called; finish returns the answer's status.
func (h *harness) holdPatchMe(session *http.Cookie) (finish func() int) {
	h.t.Helper()
	u, _ := url.Parse(h.srv.URL)
	conn, err := net.Dial("tcp", u.Host)
	if err != nil {
		h.t.Fatal(err)
	}
	h.t.Cleanup(func() { conn.Close() })
	body := `{"display_name":"renamed"}`
	fmt.Fprintf(conn, "PATCH /api/v1/me HTTP/1.1\r\nHost: %s\r\nCookie: %s=%s\r\nX-Redrop-Request: 1\r\nContent-Type: application/json\r\nContent-Length: %d\r\n\r\n",
		u.Host, session.Name, session.Value, len(body))
	// Let the server authenticate the headers and wait for the body.
	time.Sleep(200 * time.Millisecond)
	return func() int {
		conn.Write([]byte(body))
		conn.SetReadDeadline(time.Now().Add(10 * time.Second))
		resp, err := http.ReadResponse(bufio.NewReader(conn), nil)
		if err != nil {
			h.t.Fatal(err)
		}
		resp.Body.Close()
		return resp.StatusCode
	}
}

func (h *harness) bearerStatus(token, path string) int {
	h.t.Helper()
	r := h.bearer("GET", path, token)
	r.Body.Close()
	return r.StatusCode
}

// A profile change sent before a suspension, whose body arrives after it,
// is refused and leaves the account suspended.
func TestHeldProfileChangeCannotUndoSuspension(t *testing.T) {
	h := newHarness(t)
	h.setupAdmin()
	session, id := h.invitedAs("member", api.RoleUser)
	admin := h.session
	h.session = session
	r := h.do("POST", "/api/v1/tokens", api.CreateTokenRequest{Name: "cli"}, true)
	expectStatus(t, r, 201, "token")
	token := decode[api.CreatedToken](t, r).Secret
	h.session = admin

	finish := h.holdPatchMe(session)
	yes := true
	expectStatus(t, h.do("PATCH", "/api/v1/admin/users/"+id, api.AdminUpdateUserRequest{Disabled: &yes}, true), 200, "suspend")
	if got := finish(); got != http.StatusUnauthorized {
		t.Fatalf("held profile change after the suspension: %d, want 401", got)
	}
	if got := h.bearerStatus(token, "/api/v1/me"); got == http.StatusOK {
		t.Fatal("the suspended account's API token works again")
	}
}

// A profile change sent before a demotion, whose body arrives after it,
// cannot restore admin rights.
func TestHeldProfileChangeCannotUndoDemotion(t *testing.T) {
	h := newHarness(t)
	h.setupAdmin()
	session, id := h.invitedAs("deputy", api.RoleAdmin)
	finish := h.holdPatchMe(session)
	role := api.RoleUser
	expectStatus(t, h.do("PATCH", "/api/v1/admin/users/"+id, api.AdminUpdateUserRequest{Role: &role}, true), 200, "demote")
	if got := finish(); got != http.StatusOK {
		t.Fatalf("held profile change after the demotion: %d", got)
	}
	h.session = session
	if r := h.do("GET", "/api/v1/admin/users", nil, false); r.StatusCode != http.StatusForbidden {
		t.Fatalf("the demoted admin lists users: %d", r.StatusCode)
	}
}

// Requests another site makes a browser send without navigating (images,
// scripts, fetches) are refused on the GET routes that spend a network's
// limits, and none of them locks the network out of password sign-in.
func TestCrossSiteGetsCannotLockOutSignIn(t *testing.T) {
	h := newHarness(t)
	h.setupAdmin()
	h.session = nil
	noFollow := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	get := func(path, site, mode string) int {
		t.Helper()
		req, _ := http.NewRequest("GET", h.srv.URL+path, nil)
		if site != "" {
			req.Header.Set("Sec-Fetch-Site", site)
			req.Header.Set("Sec-Fetch-Mode", mode)
		}
		resp, err := noFollow.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		return resp.StatusCode
	}
	for _, path := range []string{"/api/v1/auth/oidc/missing/start", "/api/v1/invites/nope", "/api/v1/reset/nope"} {
		for _, site := range []string{"cross-site", "same-site"} {
			if got := get(path, site, "no-cors"); got != http.StatusForbidden {
				t.Errorf("%s from a %s image: %d, want 403", path, site, got)
			}
		}
	}
	if got := get("/api/v1/invites/nope", "same-origin", "cors"); got != http.StatusOK {
		t.Errorf("dashboard invite lookup: %d", got)
	}
	if got := get("/api/v1/reset/nope", "", ""); got != http.StatusOK {
		t.Errorf("reset lookup without fetch metadata: %d", got)
	}
	// Links followed from another site still work, and a start for a
	// provider that does not exist is not charged.
	for range 40 {
		if got := get("/api/v1/auth/oidc/missing/start", "cross-site", "navigate"); got != http.StatusSeeOther {
			t.Fatalf("followed single sign-on link: %d", got)
		}
	}
	r := h.do("POST", "/api/v1/auth/login", api.LoginRequest{Username: "admin", Password: "long-enough-password"}, true)
	expectStatus(t, r, 200, "password sign-in after cross-site requests")
}
