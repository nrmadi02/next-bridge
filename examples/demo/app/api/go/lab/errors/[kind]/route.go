package route

import (
	"context"
	"errors"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type FailReq struct {
	Kind string `path:"kind"`
}

type FailRes struct {
	Kind string `json:"kind"`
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

func fail(ctx context.Context, req FailReq) (FailRes, error) {
	switch req.Kind {
	case "bad-request":
		return FailRes{}, bridge.BadRequest("bad request")
	case "unauthorized":
		return FailRes{}, bridge.Unauthorized("unauthorized")
	case "forbidden":
		return FailRes{}, bridge.Forbidden("forbidden")
	case "not-found":
		return FailRes{}, bridge.NotFound("not found")
	case "conflict":
		return FailRes{}, bridge.Conflict("conflict")
	case "too-many-requests":
		return FailRes{}, bridge.TooManyRequests("too many requests")
	case "domain-with-data":
		return FailRes{}, errStock.New(StockData{Available: 2}, "Only 2 left")
	case "domain-without-data":
		return FailRes{}, errTeapot.New(bridge.Empty{}, "I am a teapot")
	case "unregistered":
		return FailRes{}, errUnregistered.New(bridge.Empty{}, "secret detail")
	case "ordinary":
		return FailRes{}, errors.New("secret detail")
	case "panic":
		panic("secret detail")
	case "after-headers":
		bridge.Response(ctx).Status(http.StatusCreated)
		bridge.Response(ctx).Header().Set("X-Demo", "lost")
		bridge.Response(ctx).SetCookie(&http.Cookie{Name: "lost", Value: "1"})
		return FailRes{}, bridge.Conflict("conflict")
	}
	return FailRes{Kind: req.Kind}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(fail, bridge.WithErrors(errStock, errTeapot))(w, r)
}
