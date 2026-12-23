package route

import (
	"context"
	"net/http"
	"time"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Req struct {
	ID     string           `path:"id" validate:"max=3"`
	Text   string           `form:"text" validate:"min=1,max=4"`
	Exact  string           `form:"exact" validate:"len=3|len=0"`
	Note   *string          `form:"note" validate:"omitempty,min=2"`
	Choice string           `form:"choice,omitempty" validate:"omitempty,oneof=a 'b c'"`
	UUID   string           `form:"uuid,omitempty" validate:"omitempty,uuid"`
	Email  string           `form:"email" validate:"email"`
	Count  int32            `form:"count,omitempty" validate:"omitempty,gte=2,lte=20"`
	Big    *uint            `form:"big" validate:"omitempty,gt=5"`
	Ratio  float64          `form:"ratio" validate:"lt=0.5"`
	Flag   *bool            `form:"flag"`
	At     *time.Time       `form:"at"`
	Tags   []string         `form:"tags" validate:"max=2,dive,min=2"`
	Sizes  []int8           `form:"sizes,omitempty" validate:"omitempty,len=2,dive,gt=0"`
	Quote  string           `form:"we\"ird; name=x" validate:"max=2"`
	Line   *string          `form:"new\r\nline" validate:"omitempty,max=2"`
	File   *bridge.Upload   `form:"file" validate:"required"`
	Extra  *bridge.Upload   `form:"extra,omitempty"`
	Photos []*bridge.Upload `form:"photos" validate:"max=2"`
	More   []*bridge.Upload `form:"more,omitempty" validate:"omitempty,min=2"`
}

func check(context.Context, Req) (bridge.Empty, error) { return bridge.Empty{}, nil }

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(check)(w, r)
}
