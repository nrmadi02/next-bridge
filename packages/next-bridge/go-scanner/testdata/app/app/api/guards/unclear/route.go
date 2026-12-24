package route

import (
	"context"
	"net/http"

	access "example.com/app/internal/auth"
	bridge "github.com/nrmadi02/next-bridge/go"
)

func guardUnclear(ctx context.Context, req bridge.Empty) (bridge.Empty, error) { return req, nil }

var options = []bridge.Option{bridge.Before(access.RequireUser)}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(guardUnclear, options...)(w, r) // want unresolved-error
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(guardUnclear, access.Changed)(w, r) // want unresolved-error
}

func PUT(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(guardUnclear, access.Addressed)(w, r) // want unresolved-error
}

func init() { access.Overridden = bridge.MaxBodySize(1) }

func PATCH(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(guardUnclear, access.Overridden)(w, r) // want unresolved-error
}

func DELETE(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(guardUnclear, bridge.Option(bridge.Before(access.RequireUser)))(w, r) // want unresolved-error
}
