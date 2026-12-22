package route

import (
	"context"
	"net/http"

	"example.com/app/internal/blog"
	bridge "github.com/nrmadi02/next-bridge/go"
)

type ListReq struct {
	Tags []string `query:"tags,omitempty" validate:"omitempty,max=5,dive,min=1"`
	Sort string   `query:"sort" validate:"oneof=newest oldest"`
	Page *int32   `query:"page" validate:"omitempty,min=1"`
}

func list(ctx context.Context, req ListReq) (blog.Page[blog.Post], error) {
	return blog.Page[blog.Post]{}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(list)(w, r)
}
