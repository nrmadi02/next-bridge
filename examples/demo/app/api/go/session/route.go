package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

// The cookie is the user name, without a signature. Never do this in a real app.
const cookieName = "session"

type Session struct {
	User string `json:"user"`
}

func current(ctx context.Context, _ bridge.Empty) (Session, error) {
	cookie, err := bridge.Request(ctx).Cookie(cookieName)
	if err != nil {
		return Session{}, bridge.Unauthorized("You are not logged in")
	}
	return Session{User: cookie.Value}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(current)(w, r)
}

type LoginReq struct {
	Body struct {
		User string `json:"user" validate:"alphanum"`
	}
}

func login(ctx context.Context, req LoginReq) (Session, error) {
	bridge.Response(ctx).SetCookie(&http.Cookie{
		Name:     cookieName,
		Value:    req.Body.User,
		MaxAge:   3600,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
	})
	return Session{User: req.Body.User}, nil
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(login)(w, r)
}

func logout(ctx context.Context, _ bridge.Empty) (bridge.Empty, error) {
	bridge.Response(ctx).SetCookie(&http.Cookie{Name: cookieName, MaxAge: -1})
	return bridge.Empty{}, nil
}

func DELETE(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(logout)(w, r)
}
