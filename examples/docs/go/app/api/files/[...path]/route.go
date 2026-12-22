package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

// #region catch-all
type ReadReq struct {
	Path []string `path:"path"`
}

// #endregion

type ReadRes struct {
	Segments []string `json:"segments"`
}

func read(ctx context.Context, req ReadReq) (ReadRes, error) {
	return ReadRes{Segments: req.Path}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(read)(w, r)
}
