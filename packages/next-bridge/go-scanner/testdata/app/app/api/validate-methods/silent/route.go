package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Checked struct {
	Name string `json:"name"`
}

func (Checked) Validate() error { return nil }

type CalledReq struct {
	Body Checked
}

func (r CalledReq) Validate() error { return r.Body.Validate() }

func called(ctx context.Context, req CalledReq) (Checked, error) { return Checked{}, nil }

func POST(w http.ResponseWriter, r *http.Request) { bridge.Handle(called)(w, r) }

type Base struct {
	Page int `query:"page"`
}

func (Base) Validate() error { return nil }

type EmbeddedReq struct {
	Base
	Body Checked
}

func embedded(ctx context.Context, req EmbeddedReq) (bridge.Empty, error) { return bridge.Empty{}, nil }

func PUT(w http.ResponseWriter, r *http.Request) { bridge.Handle(embedded)(w, r) }

// Schema has a method for another purpose.
type Schema struct {
	Name string `json:"name"`
}

func (Schema) Validate(ctx context.Context) error { return nil }

type Strict struct {
	Name string `json:"name"`
}

func (Strict) Validate() bool { return true }

type Endless *Endless

type OtherReq struct {
	Body struct {
		Schema  Schema  `json:"schema"`
		Strict  Strict  `json:"strict"`
		Ignored Checked `json:"-"`
		Endless Endless `json:"endless"`
		hidden  Checked
	}
}

func other(ctx context.Context, req OtherReq) (Checked, error) { return Checked{}, nil }

func PATCH(w http.ResponseWriter, r *http.Request) { bridge.Handle(other)(w, r) }

type PointerReq struct { // has one error, not also a warning
	Body Checked
}

func (r *PointerReq) Validate() error { return r.Body.Validate() } // want invalid-validate-method

func pointer(ctx context.Context, req PointerReq) (bridge.Empty, error) { return bridge.Empty{}, nil }

func DELETE(w http.ResponseWriter, r *http.Request) { bridge.Handle(pointer)(w, r) }
