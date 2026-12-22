package route

import (
	"context"
	"net/http"

	"example.com/both/internal/blog"
	"example.com/both/internal/shop"
	bridge "github.com/nrmadi02/next-bridge/go"
)

type WatchReq struct {
	Since *string `query:"since"`
}

func watch(ctx context.Context, req WatchReq, emit bridge.Emitter[blog.Post]) error {
	return emit(blog.Post{})
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Stream(watch, bridge.WithErrors(shop.ErrLocked))(w, r)
}
