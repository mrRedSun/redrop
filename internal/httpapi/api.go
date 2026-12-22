// Package httpapi is the JSON API transport (Fuego). Handlers only decode
// input, call the accounts/sharing services, and map results to wire types.
package httpapi

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"reflect"

	"github.com/getkin/kin-openapi/openapi3"
	"github.com/go-fuego/fuego"
	"github.com/go-fuego/fuego/option"

	"github.com/mrRedSun/redrop/internal/accounts"
	"github.com/mrRedSun/redrop/internal/config"
	"github.com/mrRedSun/redrop/internal/netutil"
	"github.com/mrRedSun/redrop/internal/sharing"
	"github.com/mrRedSun/redrop/internal/tunnel"
)

// Build stamps, set with -ldflags at build time. Commit is the abbreviated
// git revision, Date the RFC 3339 build time; both may be empty in a plain
// `go build`, which reports version "dev".
var (
	Version = "dev"
	Commit  = ""
	Date    = ""
)

// MinCLIVersion is the oldest CLI this server still supports. Older CLIs
// get a warning from `redrop version`. Bump it only for a breaking change
// to the API the CLI depends on, since a CLI older than this cannot even
// self-update reliably.
const MinCLIVersion = "0.0.0"

type API struct {
	accounts  *accounts.Service
	owner     ownerAPI
	uploads   uploadAPI
	reviews   reviewAPI
	live      liveAPI
	tunnelOps tunnelService
	reports   reportIntake
	admin     adminAPI
	cfg       *config.Config
	clients   *netutil.ClientResolver
	log       *slog.Logger
	cookies   cookies
	server    *fuego.Server
	tunnels   *tunnel.Registry // live tunnel connections
	ready     readiness        // /readyz
}

func New(acc *accounts.Service, sh *sharing.Service, tunnels *tunnel.Registry, ready readiness, cfg *config.Config, clients *netutil.ClientResolver, log *slog.Logger) *API {
	a := &API{
		accounts:  acc,
		owner:     ownerAPI{artifacts: sh.Artifacts(), feedback: sh.Feedback()},
		uploads:   uploadAPI{uploads: sh.Uploads()},
		reviews:   reviewAPI{reviews: sh.Reviews()},
		live:      liveAPI{live: sh.Live()},
		tunnelOps: sh.Tunnels(),
		reports:   sh.Reports(),
		admin:     adminAPI{users: acc.Administration(), moderation: sh.Moderation()},
		tunnels:   tunnels,
		ready:     ready,
		cfg:       cfg,
		clients:   clients,
		log:       log,
		cookies:   cookies{insecure: cfg.Insecure},
	}
	a.server = fuego.NewServer(
		fuego.WithoutStartupMessages(),
		// Fuego's access log writes raw paths, which can hold one-time
		// secrets (invite and reset tokens). Requests are logged only by
		// logRequests, which redacts them.
		fuego.WithLoggingMiddleware(fuego.LoggingConfig{DisableRequest: true, DisableResponse: true}),
		fuego.WithLogHandler(levelFloor{Handler: log.Handler(), min: slog.LevelInfo}),
		fuego.WithMaxBodySize(1<<20),
		fuego.WithErrorSerializer(sendProblem),
		fuego.WithSecurity(openapi3.SecuritySchemes{
			"bearer": &openapi3.SecuritySchemeRef{Value: openapi3.NewSecurityScheme().
				WithType("http").WithScheme("bearer").WithDescription("API token (rdp_…)")},
			"session": &openapi3.SecuritySchemeRef{Value: openapi3.NewSecurityScheme().
				WithType("apiKey").WithIn("cookie").WithName(a.cookies.sessionName()).WithDescription("Dashboard session")},
		}),
		fuego.WithEngineOptions(
			fuego.WithErrorHandler(func(ctx context.Context, err error) error { return toProblem(ctx, err) }),
			fuego.WithOpenAPIGeneratorSchemaCustomizer(rawJSONSchema),
			fuego.WithOpenAPIConfig(fuego.OpenAPIConfig{
				DisableLocalSave:     true,
				DisableMessages:      true,
				DisableDefaultServer: true,
				PrettyFormatJSON:     true,
				SpecURL:              "/api/openapi.json",
				SwaggerURL:           "/api/docs",
				DisableSwaggerUI:     !cfg.APIDocs,
				Info: &openapi3.Info{
					Title:       "redrop API",
					Description: "Share agent artifacts through expiring, optionally protected links.",
					Version:     Version,
				},
			}),
		),
	)
	a.routes()
	a.server.RegisterOpenAPIRoutes(a.server)
	return a
}

// levelFloor drops records below min. Fuego logs through the default slog
// logger, which New points at redrop's handler; its debug messages include
// decoded request bodies, with passwords and one-time tokens, so they must
// never be written whatever level redrop's logger runs at.
type levelFloor struct {
	slog.Handler
	min slog.Level
}

func (h levelFloor) Enabled(ctx context.Context, l slog.Level) bool {
	return l >= h.min && h.Handler.Enabled(ctx, l)
}

func (h levelFloor) WithAttrs(a []slog.Attr) slog.Handler {
	return levelFloor{Handler: h.Handler.WithAttrs(a), min: h.min}
}

func (h levelFloor) WithGroup(name string) slog.Handler {
	return levelFloor{Handler: h.Handler.WithGroup(name), min: h.min}
}

// Mount registers extra non-API handlers (dashboard, installers) on the app origin.
func (a *API) Mount(pattern string, h http.HandlerFunc) {
	fuego.GetStd(a.server, pattern, h, option.Hide())
}

// Handler is the app-origin handler with security headers and logging.
func (a *API) Handler() http.Handler {
	return a.logRequests(a.securityHeaders(a.server.Mux))
}

// OpenAPI returns the generated OpenAPI document.
func (a *API) OpenAPI() ([]byte, error) {
	return a.server.OutputOpenAPISpec().MarshalJSON()
}

// rawJSONSchema documents a json.RawMessage field (a review event, passed
// through as its canonical JSON) as the object it always is.
func rawJSONSchema(_ string, t reflect.Type, _ reflect.StructTag, schema *openapi3.Schema) error {
	if t == reflect.TypeFor[json.RawMessage]() {
		schema.Type = &openapi3.Types{openapi3.TypeObject}
		schema.Nullable = false
	}
	return nil
}
