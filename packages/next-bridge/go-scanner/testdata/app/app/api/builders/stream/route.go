package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type GetReq struct {
	Form string `form:"form"` // want body-not-allowed
	Body string // want body-not-allowed
}

func get(ctx context.Context, req GetReq, emit bridge.Emitter[string]) error { return nil }

func GET(w http.ResponseWriter, r *http.Request) { bridge.Stream(get)(w, r) }

type BothReq struct {
	Form string `form:"form"`
	Body string // want body-not-allowed
}

func both(ctx context.Context, req BothReq, emit bridge.Emitter[string]) error { return nil }

func POST(w http.ResponseWriter, r *http.Request) { bridge.Stream(both)(w, r) }

type QueryReq struct {
	Query string `query:"query"`
	Form  string `form:"form"` // want query-with-form
}

func query(ctx context.Context, req QueryReq, emit bridge.Emitter[string]) error { return nil }

func PUT(w http.ResponseWriter, r *http.Request) { bridge.Stream(query)(w, r) }

type FormReq struct {
	File *bridge.Upload `form:"file"`
}

func streamForm(ctx context.Context, req FormReq, emit bridge.Emitter[string]) error { return nil }

func PATCH(w http.ResponseWriter, r *http.Request) { bridge.Stream(streamForm)(w, r) }

type BodyReq struct {
	Query string `query:"query"`
	Body  string
}

func streamBody(ctx context.Context, req BodyReq, emit bridge.Emitter[string]) error { return nil }

func DELETE(w http.ResponseWriter, r *http.Request) { bridge.Stream(streamBody)(w, r) }
