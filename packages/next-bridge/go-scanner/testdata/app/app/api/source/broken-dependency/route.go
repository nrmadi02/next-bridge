package route

import (
	"context"
	"net/http"

	"example.com/app/internal/broken"
	bridge "github.com/nrmadi02/next-bridge/go"
)

func get(ctx context.Context, req bridge.Empty) (broken.Value, error) { return broken.Value{}, nil }

func GET(w http.ResponseWriter, r *http.Request) { bridge.Handle(get)(w, r) }
