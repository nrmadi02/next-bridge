package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type LimitReq struct {
	Body struct {
		Text string `json:"text"`
	}
}

type LimitRes struct {
	Text string `json:"text"`
}

func send(ctx context.Context, req LimitReq) (LimitRes, error) {
	return LimitRes{Text: req.Body.Text}, nil
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(send, bridge.MaxBodySize(64), bridge.TrustedOrigins("https://admin.example.com"))(w, r)
}
