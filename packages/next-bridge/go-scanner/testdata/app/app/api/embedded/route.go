package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Base struct {
	Plain string `query:"plain" json:"plain"`
}

type Deep struct {
	Deep string `query:"deep" json:"deep"`
}

type ByPointer struct {
	Deep
	Pointed string `query:"pointed" json:"pointed"`
}

type Tagged struct {
	Tagged string `query:"tagged" json:"tagged"`
}

type EmptyTag struct {
	Untagged string `query:"untagged" json:"untagged"`
}

type Named struct {
	Inner string `json:"inner"`
}

type Fields struct {
	Base
	*ByPointer
	Tagged   `validate:"nostructlevel"`
	EmptyTag `validate:""`
	*Named   `json:"named"`
	Own      *string `json:"own" validate:"omitempty,min=1"`
}

type EmbeddedReq struct {
	Base
	*ByPointer
	Tagged   `validate:"required"`
	EmptyTag `validate:""`
	Own      string `query:"own" validate:"min=1"`
	Body     struct {
		Fields
		List []Fields `json:"list"`
	}
}

func embedded(ctx context.Context, req EmbeddedReq) (bridge.Empty, error) { return bridge.Empty{}, nil }

func POST(w http.ResponseWriter, r *http.Request) { bridge.Handle(embedded)(w, r) }

type OnlyBody struct{ Body Base }

type PointerBodyReq struct{ *OnlyBody }

func pointerBody(ctx context.Context, req PointerBodyReq) (bridge.Empty, error) {
	return bridge.Empty{}, nil
}

func PUT(w http.ResponseWriter, r *http.Request) { bridge.Handle(pointerBody)(w, r) }
