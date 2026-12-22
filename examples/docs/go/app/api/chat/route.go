package route

import (
	"context"
	"net/http"
	"strings"
	"time"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type ChatReq struct {
	Body struct {
		Prompt string `json:"prompt" validate:"min=1,max=1000"`
	}
}

type ChatChunk struct {
	Text string `json:"text"`
}

type FilteredData struct {
	Word string `json:"word"`
}

var ErrFiltered = bridge.DefineError[FilteredData]("CONTENT_FILTERED", http.StatusUnprocessableEntity)

// #region handler
// Sends the prompt back, one word at a time.
func send(ctx context.Context, req ChatReq, emit bridge.Emitter[ChatChunk]) error {
	for _, word := range strings.Fields(req.Body.Prompt) {
		if word == "secret" {
			return ErrFiltered.New(FilteredData{Word: word}, "The answer was stopped by a filter")
		}
		if err := emit(ChatChunk{Text: word}); err != nil {
			return err
		}
		select {
		case <-time.After(100 * time.Millisecond):
		case <-ctx.Done(): // the client is gone
			return ctx.Err()
		}
	}
	return nil
}

// #endregion

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Stream(send, bridge.WithErrors(ErrFiltered))(w, r)
}
