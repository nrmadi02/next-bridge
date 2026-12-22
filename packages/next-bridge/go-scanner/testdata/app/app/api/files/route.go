package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

func export(ctx context.Context, req bridge.Empty) (bridge.FileResult, error) {
	return bridge.FileResult{}, nil
}

func one(ctx context.Context, req bridge.Empty) (string, error) { return "", nil }

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.File(func(ctx context.Context, req bridge.Empty) (bridge.FileResult, error) { // want anonymous-handler
		return bridge.FileResult{}, nil
	})(w, r)
}

func POST(w http.ResponseWriter, r *http.Request) { // want invalid-handler
	if r.Header.Get("Accept") == "text/csv" {
		bridge.File(export)(w, r)
		return
	}
	bridge.Handle(one)(w, r)
}

func PUT(w http.ResponseWriter, r *http.Request) {
	fn := export
	bridge.File(fn)(w, r) // want invalid-handler
}

func DELETE(w http.ResponseWriter, r *http.Request) { shared(w, r) } // want invalid-handler

func HEAD(w http.ResponseWriter, r *http.Request) { bridge.File(export)(w, r) } // want invalid-handler

var shared = bridge.File(export)

var PATCH = bridge.File(export) // want invalid-handler
