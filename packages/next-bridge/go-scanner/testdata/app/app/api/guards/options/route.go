package route

import (
	"context"
	"net/http"

	access "example.com/app/internal/auth"
	bridge "github.com/nrmadi02/next-bridge/go"
)

var guards = []func(context.Context) (access.User, error){access.Check}

var private = bridge.Before(access.RequireUser)

func guardVariable(ctx context.Context, req bridge.Empty) (bridge.Empty, error) { return req, nil }

func GET(w http.ResponseWriter, r *http.Request) { bridge.Handle(guardVariable, private)(w, r) }

func guardAlias(ctx context.Context, req bridge.Empty) (bridge.Empty, error) { return req, nil }

func POST(w http.ResponseWriter, r *http.Request) { bridge.Handle(guardAlias, access.Alias)(w, r) }

func guardElement(ctx context.Context, req bridge.Empty) (bridge.Empty, error) { return req, nil }

func PUT(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(guardElement, bridge.Before(guards[0]))(w, r)
}

func guardGeneric(ctx context.Context, req bridge.Empty) (bridge.Empty, error) { return req, nil }

func PATCH(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(guardGeneric, bridge.Before(access.Allow[bool]))(w, r)
}
