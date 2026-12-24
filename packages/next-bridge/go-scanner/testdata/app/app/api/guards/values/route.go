package route

import (
	"context"
	"net/http"

	access "example.com/app/internal/auth"
	bridge "github.com/nrmadi02/next-bridge/go"
)

func guardMethod(ctx context.Context, req bridge.Empty) (bridge.Empty, error) { return req, nil }

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(guardMethod, bridge.Before(access.Default.Require))(w, r)
}

func guardField(ctx context.Context, req bridge.Empty) (bridge.Empty, error) { return req, nil }

var service = access.Service{Admin: access.Check}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(guardField, bridge.Before(service.Admin))(w, r)
}

func guardLiteral(ctx context.Context, req bridge.Empty) (bridge.Empty, error) { return req, nil }

func PUT(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(guardLiteral, bridge.Before(func(ctx context.Context) (bool, error) { return true, nil }))(w, r)
}

func guardCall(ctx context.Context, req bridge.Empty) (bridge.Empty, error) { return req, nil }

func PATCH(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(guardCall, bridge.Before(bridge.DefineGuard(access.Check)), bridge.Before(access.RequireRole("admin")))(w, r)
}

func requireUser(ctx context.Context) (bool, error) { return true, nil }

func guardLocal(ctx context.Context, req bridge.Empty) (bridge.Empty, error) { return req, nil }

// A local variable can have the name of a real guard.
func DELETE(w http.ResponseWriter, r *http.Request) {
	requireUser := func(context.Context) (bool, error) { return true, nil }
	bridge.Handle(guardLocal, bridge.Before(requireUser))(w, r)
}
