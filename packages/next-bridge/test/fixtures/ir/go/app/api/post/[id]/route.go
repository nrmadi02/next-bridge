package route

import (
	"context"
	"net/http"

	"example.com/app/internal/blog"
	bridge "github.com/nrmadi02/next-bridge/go"
)

type GetReq struct {
	ID string `path:"id" validate:"uuid"`
}

func getById(ctx context.Context, req GetReq) (blog.Post, error) {
	return blog.Post{ID: req.ID}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(getById)(w, r)
}
