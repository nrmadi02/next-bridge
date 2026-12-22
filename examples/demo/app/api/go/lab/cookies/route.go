package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

const cookieName = "probe"

type Probe struct {
	Value *string `json:"value"`
}

func get(ctx context.Context, _ bridge.Empty) (Probe, error) {
	cookie, err := bridge.Request(ctx).Cookie(cookieName)
	if err != nil {
		return Probe{}, nil
	}
	return Probe{Value: &cookie.Value}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(get)(w, r)
}

type SetReq struct {
	Body struct {
		Value string `json:"value"`
	}
}

func set(ctx context.Context, req SetReq) (bridge.Empty, error) {
	bridge.Response(ctx).SetCookie(&http.Cookie{Name: cookieName, Value: req.Body.Value})
	return bridge.Empty{}, nil
}

func PUT(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(set)(w, r)
}
