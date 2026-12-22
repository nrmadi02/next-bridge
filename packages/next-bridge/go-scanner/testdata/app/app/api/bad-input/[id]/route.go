package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type out = bridge.Empty

type MismatchReq struct { // want path-param-mismatch
	Id   string   `path:"ID"` // want path-param-mismatch
	Same string   `query:"same"`
	Also string   `query:"same"`       // want duplicate-input-name
	Obj  struct{} `query:"obj"`        // want unsupported-type
	Data []byte   `query:"data"`       // want unsupported-type
	Fn   func()   `query:"fn"`         // want unsupported-type
	Rows [][]int  `query:"rows"`       // want unsupported-type
	None string   `query:",omitempty"` // want invalid-handler
	priv string   `query:"priv"`       // want invalid-handler
	Lost string   // want untagged-request-field
	Big  int64    `query:"big"`                  // want int64-precision
	Opt  *string  `query:"opt" validate:"min=1"` // want validate-without-omitempty
}

func get(ctx context.Context, req MismatchReq) (out, error) { return out{}, nil }

func GET(w http.ResponseWriter, r *http.Request) { bridge.Handle(get)(w, r) }

type AllReq struct {
	ID    []string `path:"id"` // want path-param-mismatch
	Query string   `query:"body"`
	Form  string   `form:"id"` // want duplicate-input-name query-with-form
	Body  struct { // want duplicate-input-name body-not-allowed
		Name string `json:"name"`
	}
}

func post(ctx context.Context, req AllReq) (out, error) { return out{}, nil }

func POST(w http.ResponseWriter, r *http.Request) { bridge.Handle(post)(w, r) }

func put(ctx context.Context, req out) (out, error) { return out{}, nil } // want path-param-mismatch

func PUT(w http.ResponseWriter, r *http.Request) { bridge.Handle(put)(w, r) }

func patch(ctx context.Context, req *MismatchReq) (out, error) { return out{}, nil } // want invalid-handler

func PATCH(w http.ResponseWriter, r *http.Request) { bridge.Handle(patch)(w, r) }
