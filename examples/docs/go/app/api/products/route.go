package route

import (
	"context"
	"errors"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

// #region create
type Status string

const (
	StatusDraft     Status = "draft"
	StatusPublished Status = "published"
)

type CreateReq struct {
	Body struct {
		Name   string   `json:"name" validate:"min=3,max=60"`
		Code   string   `json:"code" validate:"startswith=P-"` // only the server knows this rule
		Price  int      `json:"price" validate:"min=1"`
		Stock  *int     `json:"stock" validate:"omitempty,min=0"`
		Status Status   `json:"status" validate:"oneof=draft published"`
		Tags   []string `json:"tags" validate:"max=3,dive,min=2"`
	}
}

func (req CreateReq) Validate() error {
	if req.Body.Status == StatusPublished && req.Body.Stock == nil {
		return errors.New("a published product needs a stock")
	}
	return nil
}

// #endregion

type Created struct {
	ID string `json:"id"`
}

var ErrNameTaken = bridge.DefineError[bridge.Empty]("NAME_TAKEN", http.StatusConflict)

func create(ctx context.Context, req CreateReq) (Created, error) {
	if req.Body.Name == "Desk" {
		return Created{}, ErrNameTaken.New(bridge.Empty{}, "There is already a product with this name")
	}
	return Created{ID: "43"}, nil
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(create, bridge.WithErrors(ErrNameTaken))(w, r)
}
