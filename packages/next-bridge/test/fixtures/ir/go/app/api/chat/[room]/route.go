package route

import (
	"context"
	"net/http"

	"example.com/app/internal/shop"
	bridge "github.com/nrmadi02/next-bridge/go"
)

type ChatReq struct {
	Room string `path:"room"`
	Body struct {
		Prompt string `json:"prompt" validate:"min=1"`
	}
}

type Chunk struct {
	Text string `json:"text"`
	Stop string `json:"stop,omitempty" validate:"omitempty,oneof=length end"`
}

func chat(ctx context.Context, req ChatReq, emit bridge.Emitter[Chunk]) error {
	return emit(Chunk{Text: req.Body.Prompt})
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Stream(chat, bridge.WithErrors(shop.ErrLocked))(w, r)
}
