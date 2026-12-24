// Package route has one uncalled Validate in each request, so that TestUncalledHints can add every hint.
package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"

	"example.com/shared/rules"
)

type Checked struct {
	Name string `json:"name"`
}

func (c Checked) Validate() error { return nil }

type ByPointer struct {
	Name string `json:"name"`
}

func (c *ByPointer) Validate() error { return nil }

type BodyReq struct {
	Body Checked // want uncalled-validate-method
}

func body(ctx context.Context, req BodyReq) (bridge.Empty, error) { return bridge.Empty{}, nil }

func POST(w http.ResponseWriter, r *http.Request) { bridge.Handle(body)(w, r) }

type Rows []map[string][2]*ByPointer

type NestedReq struct {
	Body *struct {
		Group struct {
			Rows *Rows `json:"rows"` // want uncalled-validate-method
		} `json:"group"`
	}
}

func nested(ctx context.Context, req NestedReq) (bridge.Empty, error) { return bridge.Empty{}, nil }

func PUT(w http.ResponseWriter, r *http.Request) { bridge.Handle(nested)(w, r) }

// Tree refers to itself, and its embedded struct only lends it the method.
type Tree struct {
	Checked
	*Loop
	Parent   *Tree           `json:"parent"`
	Children []Tree          `json:"children"`
	ByName   map[string]Tree `json:"byName"`
}

type Loop struct {
	*Loop
	Trees []*Tree `json:"trees"`
}

type TreeReq struct {
	Body Tree // want uncalled-validate-method
}

func tree(ctx context.Context, req TreeReq) (bridge.Empty, error) { return bridge.Empty{}, nil }

func PATCH(w http.ResponseWriter, r *http.Request) { bridge.Handle(tree)(w, r) }

type Kind string

func (k Kind) Validate() error { return nil }

type QueryReq struct {
	Kinds []Kind `query:"kinds"` // want uncalled-validate-method
	Again Kind   `query:"again"`
}

func query(ctx context.Context, req QueryReq) (bridge.Empty, error) { return bridge.Empty{}, nil }

func GET(w http.ResponseWriter, r *http.Request) { bridge.Handle(query)(w, r) }

type ForeignReq struct {
	Body struct {
		Range KindRange `json:"range"`
	}
}

// KindRange has a field of a type from another module, and a pointer type without methods.
type KindRange struct {
	Range **rules.Range `json:"range"` // want uncalled-validate-method
}

func foreign(ctx context.Context, req ForeignReq) (bridge.Empty, error) { return bridge.Empty{}, nil }

func DELETE(w http.ResponseWriter, r *http.Request) { bridge.Handle(foreign)(w, r) }
