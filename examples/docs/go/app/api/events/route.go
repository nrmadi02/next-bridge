package route

import (
	"context"
	"errors"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

// #region validate
type CreateReq struct {
	Body struct {
		StartsOn string `json:"startsOn" validate:"datetime=2006-01-02"`
		EndsOn   string `json:"endsOn" validate:"datetime=2006-01-02"`
	}
}

func (req CreateReq) Validate() error {
	if req.Body.EndsOn < req.Body.StartsOn {
		return errors.New("the event ends before it starts")
	}
	return nil
}

// #endregion

func create(ctx context.Context, req CreateReq) (bridge.Empty, error) {
	return bridge.Empty{}, nil
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(create)(w, r)
}
