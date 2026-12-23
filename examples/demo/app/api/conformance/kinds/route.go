package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

// Rules has every rule with a number that browsers check.
type Rules[T any] struct {
	Min     T            `json:"min" validate:"min=2"`
	Max     T            `json:"max" validate:"max=4"`
	Len     T            `json:"len" validate:"len=3"`
	Gt      T            `json:"gt" validate:"gt=2"`
	Gte     T            `json:"gte" validate:"gte=2"`
	Lt      T            `json:"lt" validate:"lt=4"`
	Lte     T            `json:"lte" validate:"lte=4"`
	Range   T            `json:"range" validate:"gt=1,lt=5"`
	AnyOf   T            `json:"anyOf" validate:"len=2|gte=4"`
	Omit    T            `json:"omit,omitempty" validate:"omitempty,min=2"`
	Late    T            `json:"late,omitempty" validate:"lte=4,omitempty,gt=2"`
	Pointer *T           `json:"pointer" validate:"omitempty,gte=2,lt=4"`
	List    []T          `json:"list" validate:"dive,min=2"`
	Map     map[string]T `json:"map" validate:"dive,omitempty,max=4"`
}

// Quoted has numbers that are sent as strings, so they keep every digit.
type Quoted[T any] struct {
	Min     T  `json:"min,string" validate:"min=2"`
	Max     T  `json:"max,string" validate:"max=9007199254740991"`
	Len     T  `json:"len,string" validate:"len=3"`
	Gt      T  `json:"gt,string" validate:"gt=2"`
	Gte     T  `json:"gte,string" validate:"gte=2"`
	Lt      T  `json:"lt,string" validate:"lt=9007199254740991"`
	Lte     T  `json:"lte,string" validate:"lte=4"`
	Oneof   T  `json:"oneof,string" validate:"oneof=2 30 9223372036854775807"`
	AnyOf   T  `json:"anyOf,string" validate:"len=2|gte=4"`
	Omit    T  `json:"omit,string,omitempty" validate:"omitempty,min=2"`
	Pointer *T `json:"pointer,string" validate:"omitempty,oneof=1 2|gt=4"`
	Any     T  `json:"any,string"`
}

// Choice has the rules for texts and integers.
type Choice[T any] struct {
	Oneof   T   `json:"oneof" validate:"oneof=2 30 100"`
	AnyOf   T   `json:"anyOf" validate:"oneof=1 2|len=3"`
	Pointer *T  `json:"pointer" validate:"omitempty,oneof=0 7"`
	List    []T `json:"list" validate:"max=3,dive,oneof=1 22"`
	Any     T   `json:"any"`
}

type Integer[T any] struct {
	Rules[T]
	Choice Choice[T] `json:"choice"`
}

// The types int64 and uint64 are only here as strings. Without quotes, the codegen warns about them, and
// int and uint are the same for the validation.
type Req struct {
	Body struct {
		String  Rules[string]           `json:"string"`
		Choice  Choice[string]          `json:"choice"`
		Int     Integer[int]            `json:"int"`
		Int8    Integer[int8]           `json:"int8"`
		Int16   Integer[int16]          `json:"int16"`
		Int32   Integer[int32]          `json:"int32"`
		Uint    Integer[uint]           `json:"uint"`
		Uint8   Integer[uint8]          `json:"uint8"`
		Uint16  Integer[uint16]         `json:"uint16"`
		Uint32  Integer[uint32]         `json:"uint32"`
		Int64   Quoted[int64]           `json:"int64"`
		Uint64  Quoted[uint64]          `json:"uint64"`
		Float64 Rules[float64]          `json:"float64"`
		List    Rules[[]bool]           `json:"list"`
		Map     Rules[map[string]int32] `json:"map"`
	}
}

func check(context.Context, Req) (bridge.Empty, error) { return bridge.Empty{}, nil }

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(check)(w, r)
}
