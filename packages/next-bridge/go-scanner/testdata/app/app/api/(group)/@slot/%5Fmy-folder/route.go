package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Inner struct{ Other bool }

// ping has a response type with the same name as one in another route.
func ping(ctx context.Context, req bridge.Empty) (Inner, error) { return Inner{}, nil }

func GET(w http.ResponseWriter, r *http.Request) { bridge.Handle(ping)(w, r) }
