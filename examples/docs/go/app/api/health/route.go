package route

import (
	"context"
	"net/http"
	"time"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Health struct {
	CheckedAt time.Time `json:"checkedAt"`
}

func ping(ctx context.Context, _ bridge.Empty) (Health, error) {
	return Health{CheckedAt: time.Now()}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(ping)(w, r)
}
