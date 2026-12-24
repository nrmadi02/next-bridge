package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

func bare(ctx context.Context, req bridge.Empty) (struct{ A string }, error) {
	return struct{ A string }{}, nil
}

func GET(w http.ResponseWriter, r *http.Request) { bridge.Handle(bare)(w, r) }
