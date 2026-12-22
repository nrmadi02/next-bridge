package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

func events(ctx context.Context, req bridge.Empty, emit bridge.Emitter[string]) error { return nil }

func one(ctx context.Context, req bridge.Empty) (string, error) { return "", nil }

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Stream(func(ctx context.Context, req bridge.Empty, emit bridge.Emitter[string]) error { return nil })(w, r) // want anonymous-handler
}

func POST(w http.ResponseWriter, r *http.Request) { // want invalid-handler
	if r.Header.Get("Accept") == "text/event-stream" {
		bridge.Stream(events)(w, r)
		return
	}
	bridge.Handle(one)(w, r)
}

func PUT(w http.ResponseWriter, r *http.Request) {
	fn := events
	bridge.Stream(fn)(w, r) // want invalid-handler
}

func DELETE(w http.ResponseWriter, r *http.Request) { shared(w, r) } // want invalid-handler

func HEAD(w http.ResponseWriter, r *http.Request) { bridge.Stream(events)(w, r) } // want invalid-handler

var shared = bridge.Stream(events)

var PATCH = bridge.Stream(events) // want invalid-handler
