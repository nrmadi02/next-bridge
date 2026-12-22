package route

import (
	"context"
	"errors"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Range struct {
	From int32 `json:"from"`
	To   int32 `json:"to"`
}

type RangeReq struct{ Body Range }

func (r RangeReq) Validate() error {
	if r.Body.From > r.Body.To {
		return errors.New("from must not be after to")
	}
	return nil
}

func check(ctx context.Context, req RangeReq) (Range, error) {
	return req.Body, nil
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(check)(w, r)
}
