package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Session struct {
	User string `json:"user"`
}

// #region current
func current(ctx context.Context, _ bridge.Empty) (Session, error) {
	cookie, err := bridge.Request(ctx).Cookie("user")
	if err != nil {
		return Session{}, bridge.Unauthorized("You are not logged in")
	}
	return Session{User: cookie.Value}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(current)(w, r)
}

// #endregion

// #region login
type LoginReq struct {
	Body struct {
		User string `json:"user" validate:"alphanum"`
	}
}

func login(ctx context.Context, req LoginReq) (bridge.Empty, error) {
	// A real app stores a signed or random session ID instead of the name.
	bridge.Response(ctx).SetCookie(&http.Cookie{Name: "user", Value: req.Body.User, HttpOnly: true})
	return bridge.Empty{}, nil
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(login)(w, r)
}

// #endregion
