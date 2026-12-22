package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type ReadReq struct {
	Path []string `path:"path"`
}

type File struct {
	Path []string `json:"path"`
}

func read(ctx context.Context, req ReadReq) (File, error) {
	return File{Path: req.Path}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(read)(w, r)
}
