package route

import (
	"context"
	"net/http"
	"os"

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
	bridge.Handle(current)(w, r)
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
	setSession(ctx, id, int(auth.SessionLifetime.Seconds()))
	return bridge.Empty{}, nil
}

func logout(ctx context.Context, _ bridge.Empty) (bridge.Empty, error) {
	if cookie, err := bridge.Request(ctx).Cookie("session"); err == nil {
		if err := auth.EndSession(ctx, cookie.Value); err != nil {
			return bridge.Empty{}, err
		}
	}
	setSession(ctx, "", -1) // the browser deletes the cookie
	return bridge.Empty{}, nil
}

func setSession(ctx context.Context, id string, maxAge int) {
	bridge.Response(ctx).SetCookie(&http.Cookie{
		Name:     "session",
		Value:    id,
		MaxAge:   maxAge,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   os.Getenv("NODE_ENV") != "development",
	})
}

// #endregion

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(login)(w, r)
}

func DELETE(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(logout)(w, r)
}
