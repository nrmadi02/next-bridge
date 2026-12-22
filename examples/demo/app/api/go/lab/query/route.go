package route

import (
	"context"
	"errors"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type SearchReq struct {
	Q      string   `query:"q"`
	Page   int32    `query:"page,omitempty" validate:"omitempty,min=1"`
	Strict *bool    `query:"strict"`
	Tags   []string `query:"tags"`
	Labels []string `query:"labels,omitempty"`
	From   *int32   `query:"from"`
	To     *int32   `query:"to"`
}

func (r SearchReq) Validate() error {
	if r.From != nil && r.To != nil && *r.From > *r.To {
		return errors.New("from must not be after to")
	}
	return nil
}

type SearchRes struct {
	Q      string   `json:"q"`
	Page   int32    `json:"page"`
	Strict *bool    `json:"strict"`
	Tags   []string `json:"tags"`
	Labels []string `json:"labels,omitempty"`
}

func search(ctx context.Context, req SearchReq) (SearchRes, error) {
	return SearchRes{Q: req.Q, Page: req.Page, Strict: req.Strict, Tags: req.Tags, Labels: req.Labels}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(search)(w, r)
}
