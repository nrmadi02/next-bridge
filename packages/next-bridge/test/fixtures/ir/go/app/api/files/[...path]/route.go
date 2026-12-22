package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type ReadReq struct {
	Path []string `path:"path"`
}

type FileInfo struct {
	Segments []string `json:"segments"`
}

func read(ctx context.Context, req ReadReq) (*FileInfo, error) {
	return &FileInfo{Segments: req.Path}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(read)(w, r)
}
