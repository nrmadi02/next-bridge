package route

import (
	"context"
	"encoding/json"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Req struct {
	Body struct {
		Negative  int8     `json:"negative" validate:"min=-5,max=-1"`
		Around    int16    `json:"around" validate:"gt=-3,lt=3"`
		Oneof     int32    `json:"oneof" validate:"oneof=-1 0 007 0x8 1000"`
		Uint32    uint32   `json:"uint32" validate:"lt=4294967295"`
		Safe      int      `json:"safe" validate:"min=-9007199254740991,max=9007199254740991"`
		SafeUint  uint     `json:"safeUint" validate:"gte=9007199254740991"`
		Zero      float64  `json:"zero" validate:"gte=0"`
		Positive  float64  `json:"positive" validate:"gt=0"`
		Fraction  float64  `json:"fraction" validate:"min=-0.1,max=0.3"`
		Large     float64  `json:"large" validate:"lt=1e21,omitempty,gt=2.5"`
		Exact     float64  `json:"exact" validate:"len=0.1|len=-1e-7"`
		Omit      float64  `json:"omit,omitempty" validate:"omitempty,min=0.5"`
		Pointer   *float64 `json:"pointer" validate:"omitempty,min=0.5"`
		Any       float64  `json:"any"`
		Bool      bool     `json:"bool"`
		QuotedInt int8     `json:"quotedInt,string" validate:"min=-3,max=3"`
		QuotedAny *float64 `json:"quotedAny,string"`
		QuotedF64 float64  `json:"quotedFloat,string,omitempty" validate:"omitempty,max=0.5"`
		QuotedB   bool     `json:"quotedBool,string"`
		// Only the server checks these rules.
		Float32  float32     `json:"float32" validate:"max=0.1"`
		Unsafe   int         `json:"unsafe" validate:"max=9007199254740993"`
		Octal    int32       `json:"octal" validate:"min=010"`
		Number   json.Number `json:"number"`
		Ne       int32       `json:"ne" validate:"ne=3,max=5"`
		Required int32       `json:"required" validate:"required,max=5"`
		NilFails *int32      `json:"nilFails" validate:"max=5,omitempty"`
		Flag     bool        `json:"flag,omitempty" validate:"omitempty,eq=false"`
	}
}

func check(context.Context, Req) (bridge.Empty, error) { return bridge.Empty{}, nil }

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(check)(w, r)
}
