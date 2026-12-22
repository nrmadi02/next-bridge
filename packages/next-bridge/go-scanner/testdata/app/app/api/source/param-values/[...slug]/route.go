package route

import (
	"context"
	"net/http"
	"strings"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Req struct {
	Slug []string `path:"slug"`
}

func show(ctx context.Context, req Req) (string, error) {
	values := ParamValues(bridge.Request(ctx), "slug")
	return strings.Join(values, "/"), nil
}

func GET(w http.ResponseWriter, r *http.Request) { bridge.Handle(show)(w, r) }
