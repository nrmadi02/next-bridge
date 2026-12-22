package route

import (
	"context"
	"errors"
	"io"
	"net/http"

	"example.com/demo/internal/files"
	bridge "github.com/nrmadi02/next-bridge/go"
)

type OpenReq struct {
	// Kind says what happens after Size bytes.
	Kind   string `path:"kind"`
	Size   int32  `query:"size,omitempty" validate:"omitempty,min=0"`
	Name   string `query:"name,omitempty"`
	Type   string `query:"type,omitempty"`
	Inline *bool  `query:"inline"`
	// ID names this file in the log of the server.
	ID string `query:"id,omitempty"`
}

type StockData struct {
	Available int32 `json:"available"`
}

var errStock = bridge.DefineError[StockData]("OUT_OF_STOCK", http.StatusConflict)

func open(ctx context.Context, req OpenReq) (bridge.FileResult, error) {
	end := func() error { return io.EOF }
	switch req.Kind {
	case "error":
		end = func() error { return errors.New("secret detail") }
	case "panic":
		end = func() error { panic("secret detail") }
	case "domain":
		end = func() error { return errStock.New(StockData{Available: 2}, "Only 2 left") }
	case "endless":
		end = func() error {
			<-ctx.Done()
			return ctx.Err()
		}
	case "not-found":
		return bridge.FileResult{}, bridge.NotFound("not found")
	case "headers":
		res := bridge.Response(ctx)
		res.Status(http.StatusAccepted)
		res.Header().Set("X-Demo", "yes")
		res.Header().Set("Cache-Control", "private, max-age=5")
		res.Header().Set("Content-Type", "text/html")
		res.Header().Set("Content-Disposition", "inline")
		res.Header().Set("Content-Length", "1")
		res.SetCookie(&http.Cookie{Name: "first", Value: "abc123", MaxAge: 60, HttpOnly: true})
		res.SetCookie(&http.Cookie{Name: "second", Value: "2", Path: "/api"})
	}
	return bridge.FileResult{
		Filename:    req.Name,
		ContentType: req.Type,
		Inline:      req.Inline != nil && *req.Inline,
		Body:        files.NewBody(ctx, req.ID, req.Size, end),
	}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.File(open, bridge.WithErrors(errStock))(w, r)
}
