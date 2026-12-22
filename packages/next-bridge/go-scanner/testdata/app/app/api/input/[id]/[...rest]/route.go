package route

import (
	"context"
	"net/http"
	"time"

	"github.com/nrmadi02/next-bridge/go"
)

type Paging struct {
	Page  int32  `query:"page,omitempty" validate:"omitempty,min=1"`
	Limit *int32 `query:"limit"`
}

type ListReq struct {
	Paging
	*Range
	Rest  []string   `path:"rest"`
	ID    string     `path:"id"`
	Kinds []Kind     `query:"kinds" validate:"dive,oneof=a b"`
	Kind  Kind       `query:"kind"` // want enum-without-oneof
	Exact *time.Time `query:"exact"`
}

func list(ctx context.Context, req ListReq) (bridge.Empty, error) { return bridge.Empty{}, nil }

func GET(w http.ResponseWriter, r *http.Request) { bridge.Handle(list)(w, r) }

type CreateReq struct {
	ID      string   `path:"id"`
	Rest    []string `path:"rest"`
	Title   string   `form:"title" json:"ignored"`
	Numbers []int32  `form:"numbers,omitempty"`
}

func create(ctx context.Context, req CreateReq) (bridge.Empty, error) { return bridge.Empty{}, nil }

func POST(w http.ResponseWriter, r *http.Request) { bridge.Handle(create)(w, r) }

type UpdateReq struct {
	ID   string   `path:"id"`
	Rest []string `path:"rest"`
	Body *struct {
		Title string `json:"title"`
	} `validate:"omitempty"`
}

func update(ctx context.Context, req UpdateReq) (bridge.Empty, error) { return bridge.Empty{}, nil }

func PATCH(w http.ResponseWriter, r *http.Request) { bridge.Handle(update)(w, r) }
