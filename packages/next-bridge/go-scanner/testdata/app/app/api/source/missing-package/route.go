package route

import (
	"context"
	"net/http"

	"example.com/app/internal/missing" // want invalid-source
	bridge "github.com/nrmadi02/next-bridge/go"
)

func get(ctx context.Context, req bridge.Empty) (missing.T, error) { panic("stub") }

func GET(w http.ResponseWriter, r *http.Request) { bridge.Handle(get)(w, r) }
