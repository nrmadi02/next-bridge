package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

func op(ctx context.Context, req bridge.Empty) (bridge.Empty, error) { return bridge.Empty{}, nil }

func generic[T any](ctx context.Context, req bridge.Empty) (T, error) { panic("stub") }

// Every shape in this function is allowed, except that there is no name.
func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(func(ctx context.Context, req bridge.Empty) (string, error) { return "", nil })(w, r) // want anonymous-handler
}

func POST(w http.ResponseWriter, r *http.Request) { // want invalid-handler
	if r.Header.Get("X-A") != "" {
		bridge.Handle(op)(w, r)
		return
	}
	bridge.Handle(generic[string])(w, r)
}

func PUT(w http.ResponseWriter, r *http.Request) {
	fn := op
	bridge.Handle(fn)(w, r) // want invalid-handler
}

func PATCH(w http.ResponseWriter, r *http.Request) {
	h := bridge.Handle[bridge.Empty, int32]((generic[int32]))
	h.ServeHTTP(w, r)
}

func DELETE(w http.ResponseWriter, r *http.Request) { shared(w, r) } // want invalid-handler

func HEAD(w http.ResponseWriter, r *http.Request) { bridge.Handle(op)(w, r) } // want invalid-handler

func OPTIONS(w http.ResponseWriter, r *http.Request) { bridge.Handle(op)(w, r) } // want invalid-handler

var shared = bridge.Handle(op)
