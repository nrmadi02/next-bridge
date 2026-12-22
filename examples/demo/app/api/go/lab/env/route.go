package route

import (
	"context"
	"net/http"
	"os"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Env struct {
	NodeEnv string `json:"nodeEnv"`
}

func get(ctx context.Context, _ bridge.Empty) (Env, error) {
	return Env{NodeEnv: os.Getenv("NODE_ENV")}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(get)(w, r)
}
