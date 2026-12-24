package route

import (
	"context"
	"net/http"
	"time"

	"example.com/docs/internal/auth"
	bridge "github.com/nrmadi02/next-bridge/go"
)

type Session struct {
	User string `json:"user"`
}

func current(ctx context.Context, _ bridge.Empty) (Session, error) {
	user, err := auth.RequireUser(ctx)
	if err != nil {
		return Session{}, err
	}
	return Session{User: user.Name}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(current, bridge.Before(auth.RequireUser))(w, r)
}

// #region session
type LoginReq struct {
	Body struct {
		User     string `json:"user" validate:"max=100"`
		Password string `json:"password" validate:"max=100"`
	}
}

func login(ctx context.Context, req LoginReq) (bridge.Empty, error) {
	user, ok, err := auth.CheckPassword(ctx, req.Body.User, req.Body.Password)
	if err != nil {
		return bridge.Empty{}, err
	}
	if !ok {
		return bridge.Empty{}, bridge.Unauthorized("The name or the password is wrong")
	}
	id, err := auth.NewSession(ctx, user)
	if err != nil {
		return bridge.Empty{}, err
	}
	auth.SetSessionCookie(ctx, id, auth.SessionLifetime)
	return bridge.Empty{}, nil
}

func logout(ctx context.Context, _ bridge.Empty) (bridge.Empty, error) {
	if cookie, err := bridge.Request(ctx).Cookie("session"); err == nil {
		if err := auth.EndSession(ctx, cookie.Value); err != nil {
			return bridge.Empty{}, err
		}
	}
	auth.SetSessionCookie(ctx, "", -time.Second) // the browser deletes the cookie
	return bridge.Empty{}, nil
}

// #endregion

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(login)(w, r)
}

func DELETE(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(logout)(w, r)
}
