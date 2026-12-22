package route

import (
	"context"
	"fmt"
	"net/http"
	"time"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type WatchReq struct {
	// ID names this stream in the log of the server.
	ID string `query:"id" validate:"min=1,max=100"`
	// Every is the time between two chunks in milliseconds.
	Every int32 `query:"every,omitempty" validate:"omitempty,max=1000"`
	// Limit is the number of chunks after which the stream stays open, but says nothing more.
	Limit *int32 `query:"limit"`
}

type Tick struct {
	Index int32 `json:"index"`
	// At is the time on the server in milliseconds.
	At    float64 `json:"at"`
	Probe *string `json:"probe"`
}

// watch never ends by itself. The log shows when the handler has stopped, and why.
func watch(ctx context.Context, req WatchReq, emit bridge.Emitter[Tick]) error {
	fmt.Printf("[ticks] go %s started at %d\n", req.ID, time.Now().UnixMilli())
	defer func() {
		fmt.Printf("[ticks] go %s stopped at %d because: %v\n", req.ID, time.Now().UnixMilli(), ctx.Err())
	}()

	var probe *string
	if cookie, err := bridge.Request(ctx).Cookie("probe"); err == nil {
		probe = &cookie.Value
	}
	for i := int32(0); req.Limit == nil || i < *req.Limit; i++ {
		if err := emit(Tick{Index: i, At: float64(time.Now().UnixMilli()), Probe: probe}); err != nil {
			return err
		}
		select {
		case <-time.After(time.Duration(req.Every) * time.Millisecond):
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	<-ctx.Done()
	return ctx.Err()
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Stream(watch)(w, r)
}
