package route

import (
	"context"
	"encoding/json"
	"net/http"
	"net/netip"
	"time"

	"example.com/app/internal/audit"
	"example.com/app/internal/billing"
	"example.com/app/internal/blog"
	bridge "github.com/nrmadi02/next-bridge/go"
)

type Base struct {
	ID string `json:"id"`
}

type Extra struct {
	Hint string `json:"hint"`
}

type Inner struct {
	Value string `json:"value"`
}

type Node struct {
	Label    string `json:"label"`
	Children []Node `json:"children"`
}

type Box[T any] struct {
	Content T `json:"content"`
}

// Table has at least one field per row of the type table in section 6.2 of the design.
type Table struct {
	Base
	*Extra
	Str          string           `json:"str"`
	Flag         bool             `json:"flag"`
	Int32        int32            `json:"int32"`
	Float64      float64          `json:"float64"`
	Int          int              `json:"int"`
	Int64        int64            `json:"int64"`
	Uint64       uint64           `json:"uint64"`
	Int64String  int64            `json:"int64String,string"`
	Time         time.Time        `json:"time"`
	Bytes        []byte           `json:"bytes"`
	Slice        []string         `json:"slice"`
	Map          map[string]Inner `json:"map"`
	Ptr          *string          `json:"ptr"`
	PtrOmitempty *string          `json:"ptrOmitempty,omitempty" validate:"omitempty,min=3"`
	PtrOmitzero  *Inner           `json:"ptrOmitzero,omitzero"`
	StrOmitempty string           `json:"strOmitempty,omitempty"`
	ObjOmitempty Inner            `json:"objOmitempty,omitempty"`
	TimeOmitemp  time.Time        `json:"timeOmitempty,omitempty"`
	ObjOmitzero  Inner            `json:"objOmitzero,omitzero"`
	Any          any              `json:"any"`
	Raw          json.RawMessage  `json:"raw"`
	Text         netip.Addr       `json:"text"`
	Custom       billing.Amount   `json:"custom"`
	Role         string           `json:"role" validate:"oneof=admin 'team lead'"`
	Roles        []string         `json:"roles" validate:"dive,oneof=a b"`
	Status       blog.Status      `json:"status"`
	StatusOneof  blog.Status      `json:"statusOneof" validate:"oneof=draft"`
	PtrItems     []*Inner         `json:"ptrItems"`
	Fixed        [3]float32       `json:"fixed"`
	Tree         Node             `json:"tree"`
	Audit        audit.Entry      `json:"audit"`
	Billing      billing.Entry    `json:"billing"`
	Generic      Box[blog.Status] `json:"generic"`
	Either       string           `json:"either" validate:"len=0|min=3,excludes=0x2C"`
}

type EchoReq struct {
	Body Table
}

func echo(ctx context.Context, req EchoReq) (Table, error) {
	return req.Body, nil
}

func PUT(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(echo)(w, r)
}
