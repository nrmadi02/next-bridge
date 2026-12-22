package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Alias = bridge.Emitter[int64]

func numbers(ctx context.Context, req bridge.Empty, emit Alias) error { return nil } // want int64-precision

func GET(w http.ResponseWriter, r *http.Request) { bridge.Stream(numbers)(w, r) }

func nothing(ctx context.Context, req bridge.Empty, emit bridge.Emitter[bridge.Empty]) error { // want invalid-handler
	return nil
}

func POST(w http.ResponseWriter, r *http.Request) { bridge.Stream(nothing)(w, r) }

// Color is a string in a request, but an object in a response.
type Color struct{ R, G int }

func (*Color) UnmarshalText([]byte) error { panic("stub") }

type Chunk struct {
	Color Color `json:"color"` // want unsupported-type
}

type Req struct {
	Limit int `query:"limit" validate:"mn=1"` // want unknown-validate-rule
}

func colors(ctx context.Context, req Req, emit bridge.Emitter[Chunk]) error { return nil }

func PUT(w http.ResponseWriter, r *http.Request) { bridge.Stream(colors)(w, r) }

var errBusy = bridge.DefineError[bridge.Empty]("BUSY", 503)

func generic[T any](ctx context.Context, req bridge.Empty, emit bridge.Emitter[T]) error {
	panic("stub")
}

func PATCH(w http.ResponseWriter, r *http.Request) {
	h := bridge.Stream((generic[*bool]), bridge.WithErrors(errBusy))
	h.ServeHTTP(w, r)
}

func bad(ctx context.Context, req int, emit bridge.Emitter[string]) error { return nil } // want invalid-handler

func DELETE(w http.ResponseWriter, r *http.Request) { bridge.Stream(bad)(w, r) }
