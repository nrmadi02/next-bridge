package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type CountReq struct {
	To int32 `query:"to"`
}

type Count struct {
	Value int32 `json:"value"`
}

var ErrTooFar = bridge.DefineError[bridge.Empty]("TOO_FAR", http.StatusConflict)

func count(ctx context.Context, req CountReq, emit bridge.Emitter[Count]) error {
	for value := range req.To {
		if value == 3 {
			return ErrTooFar.New(bridge.Empty{}, "Too far")
		}
		if err := emit(Count{Value: value}); err != nil {
			return err
		}
	}
	return nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Stream(count, bridge.WithErrors(ErrTooFar))(w, r)
}
