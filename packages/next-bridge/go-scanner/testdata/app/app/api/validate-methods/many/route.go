package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"

	"example.com/shared/rules"
)

type A struct {
	A string `json:"a"`
}

func (A) Validate() error { return nil }

type B struct {
	B string `json:"b"`
}

func (B) Validate() error { return nil }

// Both has no Validate of its own, because Go does not choose one of the two.
type Both struct {
	A // want uncalled-validate-method
	B // want uncalled-validate-method
}

type Item struct {
	Name string `json:"name"`
}

func (*Item) Validate() error { return nil }

type Order struct {
	Items []Item `json:"items"` // want uncalled-validate-method uncalled-validate-method
	Last  Item   `json:"last"`
}

func (o Order) Validate() error { return nil }

type Text string

func (Text) Validate() error { return nil }

func (*Text) UnmarshalText([]byte) error { return nil }

func (Text) MarshalText() ([]byte, error) { return nil, nil }

type Code string

func (Code) Validate() error { return nil }

type CodePtr *Code

type ManyReq struct {
	Text Text  `form:"text"`           // want uncalled-validate-method
	Code *Code `form:"code,omitempty"` // want uncalled-validate-method
}

func many(ctx context.Context, req ManyReq) (bridge.Empty, error) { return bridge.Empty{}, nil }

func POST(w http.ResponseWriter, r *http.Request) { bridge.Handle(many)(w, r) }

type OrderReq struct {
	Body struct {
		Order Order   `json:"order"` // want uncalled-validate-method
		Both  Both    `json:"both"`
		Code  CodePtr `json:"code"` // want uncalled-validate-method
	}
}

func order(ctx context.Context, req OrderReq) (bridge.Empty, error) { return bridge.Empty{}, nil }

func PUT(w http.ResponseWriter, r *http.Request) { bridge.Handle(order)(w, r) }

type GenericReq[T, U any] struct {
	Kind T `query:"kind"` // want uncalled-validate-method
}

func generic(ctx context.Context, req GenericReq[Code, int]) (bridge.Empty, error) {
	return bridge.Empty{}, nil
}

func GET(w http.ResponseWriter, r *http.Request) { bridge.Handle(generic)(w, r) }

func unnamed(ctx context.Context, req struct{ Body Order }) (bridge.Empty, error) { // want uncalled-validate-method
	return bridge.Empty{}, nil
}

func PATCH(w http.ResponseWriter, r *http.Request) { bridge.Handle(unnamed)(w, r) }

type PromotedReq struct {
	Body rules.Wrap
}

func promoted(ctx context.Context, req PromotedReq) (bridge.Empty, error) { return bridge.Empty{}, nil }

func DELETE(w http.ResponseWriter, r *http.Request) { bridge.Handle(promoted)(w, r) }
