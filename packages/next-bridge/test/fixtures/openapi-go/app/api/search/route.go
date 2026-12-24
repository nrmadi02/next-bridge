// Package route has one query field for each case.
package route

import (
	"context"
	"net/http"
	"time"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type SearchReq struct {
	Text        string    `query:"text" validate:"min=2"`
	Optional    string    `query:"optional,omitempty" validate:"omitempty,min=2"`
	Pointer     *string   `query:"pointer" validate:"omitempty,min=2"`
	Int         int8      `query:"int" validate:"min=2"`
	Float       float64   `query:"float" validate:"max=2"`
	Bool        bool      `query:"bool"`
	Time        time.Time `query:"time"`
	List        []string  `query:"list"`
	ListMin     []string  `query:"listMin" validate:"min=1"`
	ListDive    []string  `query:"listDive" validate:"max=1,dive,min=2"`
	ListSkip    []string  `query:"listSkip,omitempty" validate:"omitempty,min=1,dive,min=2"`
	ListPointer *[]int8   `query:"listPointer" validate:"omitempty,min=1"`
}

func search(ctx context.Context, req SearchReq) (bridge.Empty, error) { return bridge.Empty{}, nil }

func GET(w http.ResponseWriter, r *http.Request) { bridge.Handle(search)(w, r) }
