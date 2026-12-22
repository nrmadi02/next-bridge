package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Req struct {
	Path string `path:"path"` // want path-param-mismatch
	Form string `form:"form"` // want body-not-allowed
	Body string // want body-not-allowed
}

func get(ctx context.Context, req Req) (bridge.Empty, error) { return bridge.Empty{}, nil }

func GET(w http.ResponseWriter, r *http.Request) { bridge.Handle(get)(w, r) }
