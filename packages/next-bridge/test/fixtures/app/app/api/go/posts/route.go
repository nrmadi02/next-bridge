package route

import (
	"context"
	"net/http"

	"example.com/both/internal/blog"
	"example.com/both/internal/shop"
	bridge "github.com/nrmadi02/next-bridge/go"
)

type ListReq struct {
	Tags []string `query:"tags,omitempty"`
	Page *int32   `query:"page"`
}

func list(ctx context.Context, req ListReq) (blog.Page[blog.Post], error) {
	return blog.Page[blog.Post]{}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(list)(w, r)
}

type CreateReq struct {
	Body blog.Post
}

func create(ctx context.Context, req CreateReq) (shop.Post, error) {
	return shop.Post{}, nil
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(create)(w, r)
}
