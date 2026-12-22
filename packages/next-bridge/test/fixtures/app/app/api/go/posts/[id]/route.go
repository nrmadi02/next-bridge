package route

import (
	"context"
	"net/http"

	"example.com/both/internal/blog"
	"example.com/both/internal/shop"
	bridge "github.com/nrmadi02/next-bridge/go"
)

type GetReq struct {
	ID string `path:"id"`
}

func getById(ctx context.Context, req GetReq) (blog.Post, error) {
	return blog.Post{ID: req.ID}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(getById)(w, r)
}

type UpdateReq struct {
	ID   string `path:"id"`
	Body struct {
		Title string `json:"title" validate:"min=3"`
	}
}

func update(ctx context.Context, req UpdateReq) (blog.Post, error) {
	return blog.Post{}, shop.ErrLocked.New(bridge.Empty{}, "Locked")
}

func PATCH(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(update, bridge.WithErrors(shop.ErrLocked, shop.ErrStock, shop.ErrBackorder))(w, r)
}

func remove(ctx context.Context, req GetReq) (bridge.Empty, error) {
	return bridge.Empty{}, nil
}

func DELETE(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(remove)(w, r)
}
