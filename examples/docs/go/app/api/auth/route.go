package route

import (
	"context"
	"net/http"

	"example.com/docs/internal/auth"
	"example.com/docs/internal/tokens"
	bridge "github.com/nrmadi02/next-bridge/go"
)

// #region auth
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
	started, err := tokens.Start(ctx, user)
	if err != nil {
		return bridge.Empty{}, err
	}
	tokens.SetCookies(ctx, started)
	return bridge.Empty{}, nil
}

func refresh(ctx context.Context, _ bridge.Empty) (bridge.Empty, error) {
	cookie, err := bridge.Request(ctx).Cookie("refresh_token")
	if err != nil {
		return bridge.Empty{}, bridge.Unauthorized("Log in again")
	}
	renewed, ok, err := tokens.Renew(ctx, cookie.Value)
	if err != nil {
		return bridge.Empty{}, err
	}
	if !ok {
		return bridge.Empty{}, bridge.Unauthorized("Log in again")
	}
	tokens.SetCookies(ctx, renewed)
	return bridge.Empty{}, nil
}

func logout(ctx context.Context, _ bridge.Empty) (bridge.Empty, error) {
	if cookie, err := bridge.Request(ctx).Cookie("refresh_token"); err == nil {
		if err := tokens.End(ctx, cookie.Value); err != nil {
			return bridge.Empty{}, err
		}
	}
	tokens.DeleteCookies(ctx)
	return bridge.Empty{}, nil
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(login)(w, r)
}

func PUT(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(refresh)(w, r)
}

func DELETE(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(logout)(w, r)
}

// #endregion
