package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type LoginReq struct {
	Body struct {
		Name string `json:"name"`
	}
}

type User struct {
	Name string `json:"name"`
}

type UploadReq struct {
	File *bridge.Upload `form:"file"`
}

type Upload struct {
	User string `json:"user"`
	Size int32  `json:"size"`
}

// requireUser trusts the cookie, which is the name of the user. Never do this in a real app.
var requireUser = bridge.DefineGuard(func(ctx context.Context) (User, error) {
	cookie, err := bridge.Request(ctx).Cookie("__Host-session")
	if err != nil {
		return User{}, bridge.Unauthorized("You are not logged in")
	}
	return User{Name: cookie.Value}, nil
})

func login(ctx context.Context, req LoginReq) (User, error) {
	// A browser only accepts this name with HTTPS.
	bridge.Response(ctx).SetCookie(&http.Cookie{
		Name: "__Host-session", Value: req.Body.Name, Path: "/", HttpOnly: true, Secure: true, SameSite: http.SameSiteLaxMode,
	})
	return User{Name: req.Body.Name}, nil
}

func current(ctx context.Context, _ bridge.Empty) (User, error) {
	return requireUser(ctx)
}

func upload(ctx context.Context, req UploadReq) (Upload, error) {
	user, err := requireUser(ctx)
	if err != nil {
		return Upload{}, err
	}
	return Upload{User: user.Name, Size: int32(req.File.Size)}, nil
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(login)(w, r)
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(current, bridge.Before(requireUser))(w, r)
}

func PUT(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(upload, bridge.Before(requireUser))(w, r)
}
