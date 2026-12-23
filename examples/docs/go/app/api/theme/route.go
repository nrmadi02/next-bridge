package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Theme struct {
	Dark bool `json:"dark"`
}

// #region current
func current(ctx context.Context, _ bridge.Empty) (Theme, error) {
	cookie, err := bridge.Request(ctx).Cookie("theme")
	return Theme{Dark: err == nil && cookie.Value == "dark"}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(current)(w, r)
}

// #endregion

// #region save
type SaveReq struct {
	Body Theme
}

func save(ctx context.Context, req SaveReq) (bridge.Empty, error) {
	value := "light"
	if req.Body.Dark {
		value = "dark"
	}
	bridge.Response(ctx).SetCookie(&http.Cookie{Name: "theme", Value: value, MaxAge: 365 * 24 * 60 * 60})
	return bridge.Empty{}, nil
}

func PUT(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(save)(w, r)
}

// #endregion
