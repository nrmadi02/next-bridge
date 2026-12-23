package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Node struct {
	Name     string           `json:"name" validate:"min=1,max=3"`
	Value    *int32           `json:"value" validate:"omitempty,gte=0"`
	Children []Node           `json:"children" validate:"max=2,dive"`
	Next     *Node            `json:"next"`
	ByName   map[string]*Node `json:"byName,omitempty" validate:"omitempty,dive"`
}

type Point struct {
	X int32   `json:"x" validate:"max=9"`
	Y float64 `json:"y,omitempty" validate:"lt=0.5,omitempty"`
}

type PointPtr *Point

type Plain struct {
	PlainText string `json:"plainText" validate:"len=2"`
	PlainDeep
}

type PlainDeep struct {
	Deep []int32 `json:"deep" validate:"dive,min=1"`
}

type Maybe struct {
	MaybeText string `json:"maybeText" validate:"min=2"`
	MaybeInt  int8   `json:"maybeInt"`
}

type Tagged struct {
	TaggedText string `json:"taggedText" validate:"min=2"`
	TaggedInt  uint8  `json:"taggedInt"`
}

type Named struct {
	Text string `json:"text" validate:"min=2"`
}

type Req struct {
	Body struct {
		Plain
		*Maybe
		Tagged  `validate:"required"`
		Named   `json:"named"`
		Tree    Node  `json:"tree"`
		Next    *Node `json:"next" validate:"omitempty"`
		Point   Point `json:"point"`
		Pointer *struct {
			Point *Point `json:"point"`
			Text  string `json:"text" validate:"min=1"`
		} `json:"pointer"`
		Missing    Point    `json:"missing,omitempty"`
		Inside     Point    `json:"inside,omitzero" validate:"omitempty"`
		NoLevel    Point    `json:"noLevel" validate:"nostructlevel"`
		StructOnly Point    `json:"structOnly" validate:"structonly"`
		Ignored    Point    `json:"ignored" validate:"-"`
		Omitzero   Point    `json:"omitzero" validate:"omitzero"`
		NamedPtr   PointPtr `json:"namedPtr" validate:"omitempty"`
		NilStruct  *Point   `json:"nilStruct" validate:"omitnil"`
		// Go reports a zero struct itself, and otherwise the fields inside it.
		Required Named `json:"required" validate:"required"`
	}
}

func check(context.Context, Req) (bridge.Empty, error) { return bridge.Empty{}, nil }

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(check)(w, r)
}
