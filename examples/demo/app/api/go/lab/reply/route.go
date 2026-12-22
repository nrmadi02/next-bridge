package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Reply struct {
	OK bool `json:"ok"`
}

func send(ctx context.Context, _ bridge.Empty) (Reply, error) {
	res := bridge.Response(ctx)
	res.Status(http.StatusAccepted)
	res.Header().Set("X-Demo", "yes")
	res.Header().Set("Cache-Control", "private, max-age=5")
	res.Header().Set("Content-Type", "text/plain")
	res.SetCookie(&http.Cookie{
		Name: "first", Value: "abc123", MaxAge: 60, HttpOnly: true, Secure: true, SameSite: http.SameSiteStrictMode,
	})
	res.SetCookie(&http.Cookie{Name: "second", Value: "2", Path: "/api"})
	return Reply{OK: true}, nil
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(send)(w, r)
}

func sendNothing(ctx context.Context, _ bridge.Empty) (bridge.Empty, error) {
	bridge.Response(ctx).Status(http.StatusAccepted)
	bridge.Response(ctx).Header().Set("X-Demo", "yes")
	return bridge.Empty{}, nil
}

func DELETE(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(sendNothing)(w, r)
}
