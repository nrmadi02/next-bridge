package route

import (
	"context"
	"net/http"
)

func get(ctx context.Context, req string) (string, error) { return "", nil }

func GET(w http.ResponseWriter, r *http.Request) { bridge.Handle(get)(w, r) } // want invalid-source
