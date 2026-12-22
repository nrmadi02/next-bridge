package route

import (
	"context"
	"net/http"
	"os" // want invalid-source

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Item struct {
	Missing Unknown `json:"missing"` // want invalid-source
	Loop    Loop    `json:"loop"`
}

type Loop struct{ L Loop } // want invalid-source

func get(ctx context.Context, req bridge.Empty) (Item, error) {
	_ = ParamValues(nil, "x")
	return Item{} // want invalid-source
}

func GET(w http.ResponseWriter, r *http.Request) { bridge.Handle(get)(w, r) }
