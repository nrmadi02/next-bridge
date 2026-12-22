package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type ShowReq struct {
	Slug []string `path:"slug"`
}

type Doc struct {
	Slug []string `json:"slug"`
}

func show(ctx context.Context, req ShowReq) (Doc, error) {
	return Doc{Slug: req.Slug}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(show)(w, r)
}
