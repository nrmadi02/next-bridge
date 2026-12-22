package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

// WriteOnly is a string in a response, but a number in a request.
type WriteOnly int

func (WriteOnly) MarshalText() ([]byte, error) { panic("stub") }

// ReadOnly is a string in a request, but an object in a response.
type ReadOnly struct{ R, G int }

func (*ReadOnly) UnmarshalText([]byte) error { panic("stub") }

type hidden struct {
	A int `json:"a"`
}

type Shared struct {
	Write []*WriteOnly        `json:"write"` // want unsupported-type
	Read  map[string]ReadOnly `json:"read"`  // want unsupported-type
}

type Req struct {
	Level WriteOnly `query:"level"` // want unsupported-type
	Color ReadOnly  `query:"color"`
	Body  struct {
		Shared
		*hidden // want unsupported-type
	}
}

type Res struct {
	Shared
	*hidden
	Level WriteOnly `json:"level"`
	Color ReadOnly  `json:"-"`
}

func directions(ctx context.Context, req Req) (Res, error) { return Res{}, nil }

func POST(w http.ResponseWriter, r *http.Request) { bridge.Handle(directions)(w, r) }

type Paging struct {
	Page int `query:"page"`
}

func (Paging) Validate() error { return nil } // want invalid-validate-method

type PointerReq struct{ *Paging }

func pointer(ctx context.Context, req PointerReq) (bridge.Empty, error) { return bridge.Empty{}, nil }

func GET(w http.ResponseWriter, r *http.Request) { bridge.Handle(pointer)(w, r) }

type Sorting struct {
	Sort string `query:"sort"`
}

func (Sorting) Validate() error { return nil }

type ValuePaging struct {
	Page int `query:"page"`
}

func (ValuePaging) Validate() error { return nil }

type AmbiguousReq struct { // want invalid-validate-method
	Sorting
	ValuePaging
}

func ambiguous(ctx context.Context, req AmbiguousReq) (bridge.Empty, error) {
	return bridge.Empty{}, nil
}

func DELETE(w http.ResponseWriter, r *http.Request) { bridge.Handle(ambiguous)(w, r) }

type OwnReq struct{ *Paging }

func (OwnReq) Validate() error { return nil }

func own(ctx context.Context, req OwnReq) (bridge.Empty, error) { return bridge.Empty{}, nil }

func PATCH(w http.ResponseWriter, r *http.Request) { bridge.Handle(own)(w, r) }
