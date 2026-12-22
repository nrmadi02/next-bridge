package route

import (
	"context"
	"net/http"
	"time"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type TimeReq struct {
	Body struct {
		At time.Time `json:"at"`
	}
}

type Times struct {
	WithMilliseconds time.Time `json:"withMilliseconds"`
	WholeSecond      time.Time `json:"wholeSecond"`
}

func get(ctx context.Context, _ bridge.Empty) (Times, error) {
	second := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	return Times{WithMilliseconds: second.Add(678 * time.Millisecond), WholeSecond: second}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(get)(w, r)
}

type Seconds struct {
	Seconds int `json:"seconds"`
}

func parse(ctx context.Context, req TimeReq) (Seconds, error) {
	return Seconds{int(req.Body.At.Unix())}, nil
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(parse)(w, r)
}
