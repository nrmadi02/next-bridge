package route

// #region import
import (
	"context"
	"net/http"
	"time"

	_ "example.com/docs/internal/errorlog" // sends the internal errors of this route to another service
	bridge "github.com/nrmadi02/next-bridge/go"
)

// #endregion

type Health struct {
	CheckedAt time.Time `json:"checkedAt"`
}

func ping(ctx context.Context, _ bridge.Empty) (Health, error) {
	return Health{CheckedAt: time.Now()}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(ping)(w, r)
}
