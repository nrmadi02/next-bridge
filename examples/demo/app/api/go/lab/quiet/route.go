package route

import (
	"context"
	"net/http"
	"time"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Moment struct {
	At float64 `json:"at"`
}

// rest is quiet for longer than the 15 seconds after which the server sends a heartbeat.
func rest(ctx context.Context, _ bridge.Empty, emit bridge.Emitter[Moment]) error {
	if err := emit(Moment{At: float64(time.Now().UnixMilli())}); err != nil {
		return err
	}
	select {
	case <-time.After(16 * time.Second):
	case <-ctx.Done():
		return ctx.Err()
	}
	return emit(Moment{At: float64(time.Now().UnixMilli())})
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Stream(rest)(w, r)
}
