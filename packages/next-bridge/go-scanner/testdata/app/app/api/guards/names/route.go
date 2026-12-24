package route

import (
	"context"
	"net/http"

	access "example.com/app/internal/auth"
	bridge "github.com/nrmadi02/next-bridge/go"
)

func guardNone(ctx context.Context, req bridge.Empty) (bridge.Empty, error) { return req, nil }

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(guardNone, bridge.MaxBodySize(10))(w, r)
}

func guardOther(ctx context.Context, req bridge.Empty) (bridge.Empty, error) { return req, nil }

// The name of the package counts, not the name of the import.
func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(guardOther, bridge.Before(access.RequireUser))(w, r)
}

var requireUser = bridge.DefineGuard(access.Check)

func guardSame(ctx context.Context, req bridge.Empty, emit bridge.Emitter[string]) error { return nil }

func PUT(w http.ResponseWriter, r *http.Request) {
	bridge.Stream(guardSame, bridge.WithErrors(), (bridge.Before(requireUser)))(w, r)
}

func check(ctx context.Context) (bool, error) { return true, nil }

func guardFunc(ctx context.Context, req bridge.Empty) (bridge.FileResult, error) {
	return bridge.FileResult{}, nil
}

func PATCH(w http.ResponseWriter, r *http.Request) {
	bridge.File(guardFunc, bridge.Before[bool](check))(w, r)
}

func guardSeveral(ctx context.Context, req bridge.Empty) (bridge.Empty, error) { return req, nil }

func DELETE(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(guardSeveral, bridge.Before(access.RequireUser), bridge.MaxBodySize(1), bridge.Before(check))(w, r)
}
