package route

import (
	"context"
	"net/http"
	"sync/atomic"
	"time"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type WatchReq struct {
	Limit int32 `query:"limit"`
	// Hold keeps the stream open and silent after the last chunk, until the caller leaves.
	Hold *bool `query:"hold"`
}

type Tick struct {
	Index int32 `json:"index"`
}

type Stopped struct {
	Count int32 `json:"count"`
}

// cancelled counts the streams whose caller has left.
var cancelled atomic.Int32

func watch(ctx context.Context, req WatchReq, emit bridge.Emitter[Tick]) error {
	for index := range req.Limit {
		if err := emit(Tick{Index: index}); err != nil {
			return err
		}
		time.Sleep(300 * time.Millisecond)
	}
	if req.Hold != nil && *req.Hold {
		<-ctx.Done()
		cancelled.Add(1)
	}
	return nil
}

func stopped(ctx context.Context, _ bridge.Empty) (Stopped, error) {
	return Stopped{Count: cancelled.Load()}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Stream(watch)(w, r)
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(stopped)(w, r)
}
