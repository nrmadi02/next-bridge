package route

import (
	"context"
	"net/http"

	"example.com/app/internal/handlers"
	bridge "github.com/nrmadi02/next-bridge/go"
)

type server struct{}

func (server) get(ctx context.Context, req bridge.Empty) (bridge.Empty, error) {
	return bridge.Empty{}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(server{}.get)(w, r) // want invalid-handler
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(handlers.Create)(w, r) // want invalid-handler
}

var PUT = bridge.Handle(handlers.Create) // want invalid-handler

func PATCH(w http.ResponseWriter, r *http.Request) { // want invalid-handler
	h := bridge.Handle[bridge.Empty, bridge.Empty]
	h(handlers.Create)(w, r)
}

// DELETE does not use the SDK, so it is left to Next.
func DELETE(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) }
