package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type ShowReq struct {
	Slug []string `path:"slug"`
}

func show(ctx context.Context, req ShowReq) ([]string, error) {
	return req.Slug, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(show)(w, r)
}
