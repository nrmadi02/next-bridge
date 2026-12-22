package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

var errBusy = bridge.DefineError[bridge.Empty]("BUSY", 503)

func plain(ctx context.Context, req bridge.Empty) (bridge.FileResult, error) {
	return bridge.FileResult{}, nil
}

func GET(w http.ResponseWriter, r *http.Request) { bridge.File(plain)(w, r) }

type Result = bridge.FileResult

func alias(ctx context.Context, req bridge.Empty) (Result, error) { return Result{}, nil }

func PATCH(w http.ResponseWriter, r *http.Request) {
	h := bridge.File((alias), bridge.WithErrors(errBusy), bridge.MaxBodySize(1))
	h.ServeHTTP(w, r)
}

type ConvertReq struct {
	Source *bridge.Upload `form:"source"`
	Width  int            `form:"width" validate:"mn=1"` // want unknown-validate-rule
}

func convert(ctx context.Context, req ConvertReq) (bridge.FileResult, error) {
	return bridge.FileResult{}, nil
}

func POST(w http.ResponseWriter, r *http.Request) { bridge.File(convert)(w, r) }

func bad(ctx context.Context, req int) (bridge.FileResult, error) { return bridge.FileResult{}, nil } // want invalid-handler

func DELETE(w http.ResponseWriter, r *http.Request) { bridge.File(bad)(w, r) }
