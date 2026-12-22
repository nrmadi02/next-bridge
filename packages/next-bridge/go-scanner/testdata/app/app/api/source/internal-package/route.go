package route

import (
	"context"
	"net/http"

	"example.com/app/other/internal/hidden" // want invalid-source
	bridge "github.com/nrmadi02/next-bridge/go"
)

func get(ctx context.Context, req bridge.Empty) (hidden.Value, error) { panic("stub") }

func GET(w http.ResponseWriter, r *http.Request) { bridge.Handle(get)(w, r) }
