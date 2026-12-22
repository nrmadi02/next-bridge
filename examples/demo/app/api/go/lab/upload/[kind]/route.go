package route

import (
	"context"
	"errors"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type FinishReq struct {
	// Kind says how the handler ends.
	Kind string         `path:"kind"`
	File *bridge.Upload `form:"file,omitempty"`
}

type FinishRes struct {
	Size int32 `json:"size"`
}

func finish(ctx context.Context, req FinishReq) (FinishRes, error) {
	switch req.Kind {
	case "error":
		return FinishRes{}, errors.New("secret detail")
	case "panic":
		panic("secret detail")
	}
	if req.File == nil {
		return FinishRes{}, nil
	}
	return FinishRes{Size: int32(req.File.Size)}, nil
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(finish, bridge.MaxBodySize(3<<20))(w, r)
}
