package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Color string

const (
	Red  Color = "red"
	Blue Color = "dark blue"
)

type Req struct {
	Body struct {
		Any         string            `json:"any"`
		Oneof       string            `json:"oneof" validate:"oneof=a 'b c' é 😀 7"`
		Escaped     string            `json:"escaped" validate:"oneof='a0x2Cb' c0x7Cd ''"`
		Color       Color             `json:"color" validate:"oneof=red 'dark blue'"`
		UUID        string            `json:"uuid" validate:"uuid"`
		Email       string            `json:"email" validate:"email"`
		LongEmail   string            `json:"longEmail" validate:"omitempty,email,max=12"`
		EmptyOrUUID string            `json:"emptyOrUuid" validate:"len=0|uuid"`
		UUIDOrEmail string            `json:"uuidOrEmail" validate:"uuid|email"`
		Pointer     *string           `json:"pointer" validate:"omitempty,uuid"`
		Emails      []string          `json:"emails" validate:"dive,email"`
		UUIDs       map[string]string `json:"uuids" validate:"max=2,dive,uuid"`
		// The browser does not know the other rules. It checks the ones around them.
		Before    string  `json:"before" validate:"alphanum,min=3"`
		Behind    string  `json:"behind" validate:"min=3,alphanum"`
		Between   string  `json:"between" validate:"min=2,startswith=a,max=4"`
		Required  string  `json:"required" validate:"required,max=4"`
		AnyOf     string  `json:"anyOf" validate:"len=0|alphanum,max=4"`
		Quoted    string  `json:"quoted,string" validate:"min=3"`
		NilFails  *string `json:"nilFails" validate:"min=3,omitempty"`
		Omitnil   string  `json:"omitnil,omitempty" validate:"omitnil,min=1"`
		Omitzero  string  `json:"omitzero,omitzero" validate:"omitzero,min=3"`
		Unchecked string  `json:"unchecked" validate:"-"`
		// Not in the request at all.
		Hidden string `json:"-" validate:"max=3"`
	}
}

func check(context.Context, Req) (bridge.Empty, error) { return bridge.Empty{}, nil }

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(check)(w, r)
}
