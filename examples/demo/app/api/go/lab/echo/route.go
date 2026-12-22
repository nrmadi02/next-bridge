package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Item struct {
	Name     string `json:"name" validate:"min=2"`
	Quantity int32  `json:"quantity" validate:"min=1"`
}

type EchoReq struct {
	Body struct {
		Text   string            `json:"text" validate:"min=3,max=20"`
		Count  int32             `json:"count" validate:"min=0"`
		Ratio  *float64          `json:"ratio"`
		Flag   bool              `json:"flag,omitempty"`
		Items  []Item            `json:"items" validate:"max=3,dive"`
		Labels map[string]string `json:"labels,omitempty"`
		Extra  any               `json:"extra,omitempty"`
	}
}

type Echo struct {
	Text   string            `json:"text"`
	Count  int32             `json:"count"`
	Ratio  *float64          `json:"ratio"`
	Flag   bool              `json:"flag"`
	Items  []Item            `json:"items"`
	Labels map[string]string `json:"labels"`
	Extra  any               `json:"extra"`
}

func send(ctx context.Context, req EchoReq) (Echo, error) {
	return Echo(req.Body), nil
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(send)(w, r)
}

type OptionalReq struct {
	Body *struct {
		Text string `json:"text"`
	}
}

type OptionalRes struct {
	Text *string `json:"text"`
}

func sendOptional(ctx context.Context, req OptionalReq) (OptionalRes, error) {
	if req.Body == nil {
		return OptionalRes{}, nil
	}
	return OptionalRes{Text: &req.Body.Text}, nil
}

func PUT(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(sendOptional)(w, r)
}
