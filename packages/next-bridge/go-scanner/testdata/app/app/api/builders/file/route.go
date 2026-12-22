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

func get(ctx context.Context, req GetReq) (bridge.FileResult, error) { return bridge.FileResult{}, nil }

func GET(w http.ResponseWriter, r *http.Request) { bridge.File(get)(w, r) }

type BothReq struct {
	Form string `form:"form"`
	Body string // want body-not-allowed
}

func both(ctx context.Context, req BothReq) (bridge.FileResult, error) {
	return bridge.FileResult{}, nil
}

func POST(w http.ResponseWriter, r *http.Request) { bridge.File(both)(w, r) }

type QueryReq struct {
	Query string `query:"query"`
	Form  string `form:"form"` // want query-with-form
}

func query(ctx context.Context, req QueryReq) (bridge.FileResult, error) {
	return bridge.FileResult{}, nil
}

func PUT(w http.ResponseWriter, r *http.Request) { bridge.File(query)(w, r) }

type FormReq struct {
	File *bridge.Upload `form:"file"`
}

func fileForm(ctx context.Context, req FormReq) (bridge.FileResult, error) {
	return bridge.FileResult{}, nil
}

func PATCH(w http.ResponseWriter, r *http.Request) { bridge.File(fileForm)(w, r) }

type BodyReq struct {
	Query string `query:"query"`
	Body  string
}

func fileBody(ctx context.Context, req BodyReq) (bridge.FileResult, error) {
	return bridge.FileResult{}, nil
}

func DELETE(w http.ResponseWriter, r *http.Request) { bridge.File(fileBody)(w, r) }
