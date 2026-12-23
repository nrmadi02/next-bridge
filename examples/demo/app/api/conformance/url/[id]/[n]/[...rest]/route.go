package route

import (
	"context"
	"net/http"
	"time"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Page struct {
	Limit  uint8  `query:"limit" validate:"min=1,max=100"`
	Offset *int32 `query:"offset" validate:"omitempty,gte=0"`
}

type Extra struct {
	ExtraText string `query:"extraText" validate:"min=2"`
	ExtraInt  int32  `query:"extraInt" validate:"max=3"`
}

type Tagged struct {
	TaggedText string `query:"taggedText" validate:"min=2"`
}

type Req struct {
	ID   string   `path:"id" validate:"uuid|len=2"`
	N    int8     `path:"n" validate:"gte=-1,lt=100"`
	Rest []string `path:"rest" validate:"max=3,dive,min=2"`
	Page
	*Extra
	Tagged `validate:"required"`
	Q      string      `query:"q" validate:"min=1,max=4"`
	Sort   string      `query:"sort,omitempty" validate:"omitempty,oneof=new old 'a b'"`
	Email  *string     `query:"email" validate:"omitempty,email"`
	Flag   bool        `query:"flag"`
	Ratio  float64     `query:"ratio,omitempty" validate:"gte=0,lte=0.5,omitempty"`
	Small  float32     `query:"small,omitempty" validate:"omitempty,max=0.1"`
	Big    uint        `query:"big,omitzero" validate:"omitempty,gt=5"`
	Bytes  []uint16    `query:"list" validate:"max=2,dive,oneof=1 300"`
	Tags   []string    `query:"tags,omitempty" validate:"omitempty,min=2,dive,len=2"`
	Late   []string    `query:"late,omitempty" validate:"min=1,omitempty,max=2"`
	Ids    []int       `query:"ids" validate:"max=3,dive,min=0"`
	At     time.Time   `query:"at,omitempty"`
	Times  []time.Time `query:"times" validate:"max=1"`
	Body   *struct {
		Text string `json:"text" validate:"min=2"`
	} `validate:"omitempty"`
}

func check(context.Context, Req) (bridge.Empty, error) { return bridge.Empty{}, nil }

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(check)(w, r)
}
