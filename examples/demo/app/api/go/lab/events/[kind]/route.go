package route

import (
	"context"
	"errors"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type PlayReq struct {
	Kind string `path:"kind"`
	// After is the number of chunks before the stream ends in the way that Kind says.
	After int32 `query:"after,omitempty" validate:"omitempty,max=10"`
}

type Chunk struct {
	Index int32   `json:"index"`
	Text  string  `json:"text"`
	Note  *string `json:"note"`
}

type StockData struct {
	Available  int32    `json:"available"`
	Warehouses []string `json:"warehouses"`
}

var (
	errStock        = bridge.DefineError[StockData]("OUT_OF_STOCK", http.StatusConflict)
	errTeapot       = bridge.DefineError[bridge.Empty]("TEAPOT", http.StatusTeapot)
	errUnregistered = bridge.DefineError[bridge.Empty]("UNREGISTERED", http.StatusConflict)
)

func play(ctx context.Context, req PlayReq, emit bridge.Emitter[Chunk]) error {
	res := bridge.Response(ctx)
	if req.Kind == "headers" {
		res.Status(http.StatusAccepted)
		res.Header().Set("X-Demo", "yes")
		res.Header().Set("Content-Type", "text/plain")
		res.Header().Set("Cache-Control", "public, max-age=60")
		res.SetCookie(&http.Cookie{Name: "first", Value: "abc123", MaxAge: 60, HttpOnly: true})
		res.SetCookie(&http.Cookie{Name: "second", Value: "2", Path: "/api"})
	}
	for i := range req.After {
		if err := emit(Chunk{Index: i, Text: "<b> & \"✓😀\"\r\n\ndata: x\u2028"}); err != nil {
			return err
		}
	}
	switch req.Kind {
	case "headers":
		res.Status(http.StatusCreated)
		res.Header().Set("X-Demo", "late")
		res.SetCookie(&http.Cookie{Name: "late", Value: "1"})
	case "not-found":
		return bridge.NotFound("not found")
	case "domain-with-data":
		return errStock.New(StockData{Available: 2}, "Only 2 left")
	case "domain-without-data":
		return errTeapot.New(bridge.Empty{}, "I am a teapot")
	case "unregistered":
		return errUnregistered.New(bridge.Empty{}, "secret detail")
	case "ordinary":
		return errors.New("secret detail")
	case "panic":
		panic("secret detail")
	}
	return nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Stream(play, bridge.WithErrors(errStock, errTeapot))(w, r)
}
