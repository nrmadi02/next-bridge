package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Pointer *bridge.Upload

type Document struct {
	File *bridge.Upload `json:"file"` // want unsupported-type
}

type FormReq struct {
	Value              bridge.Upload             `form:"value"`   // want unsupported-type
	Values             []bridge.Upload           `form:"values"`  // want unsupported-type
	List               *[]*bridge.Upload         `form:"list"`    // want unsupported-type
	Array              [2]*bridge.Upload         `form:"array"`   // want unsupported-type
	Rows               [][]*bridge.Upload        `form:"rows"`    // want unsupported-type
	Map                map[string]*bridge.Upload `form:"map"`     // want unsupported-type
	Double             **bridge.Upload           `form:"double"`  // want unsupported-type
	Named              Pointer                   `form:"named"`   // want unsupported-type
	Result             bridge.FileResult         `form:"result"`  // want unsupported-type
	Results            []*bridge.FileResult      `form:"results"` // want unsupported-type
	NoTag              *bridge.Upload            // want unsupported-type
	*bridge.FileResult                           // want unsupported-type
}

func form(ctx context.Context, req FormReq) (bridge.Empty, error) { return bridge.Empty{}, nil }

func POST(w http.ResponseWriter, r *http.Request) { bridge.Handle(form)(w, r) }

type QueryReq struct {
	Path  *bridge.Upload   `path:"path"`   // want unsupported-type path-param-mismatch
	Query []*bridge.Upload `query:"query"` // want unsupported-type
}

func query(ctx context.Context, req QueryReq) (*bridge.Upload, error) { return nil, nil } // want unsupported-type

func GET(w http.ResponseWriter, r *http.Request) { bridge.Handle(query)(w, r) }

type BodyReq struct {
	Body struct {
		Document
		Again  Document           `json:"again"`
		Result *bridge.FileResult `json:"result"` // want unsupported-type
		Hidden bridge.FileResult  `json:"-"`
	}
}

func body(ctx context.Context, req BodyReq) (Document, error) { return Document{}, nil }

func PUT(w http.ResponseWriter, r *http.Request) { bridge.Handle(body)(w, r) }

func chunks(ctx context.Context, req bridge.Empty, emit bridge.Emitter[bridge.FileResult]) error { // want unsupported-type
	return nil
}

func PATCH(w http.ResponseWriter, r *http.Request) {
	bridge.Stream(chunks, bridge.WithErrors(errFile))(w, r)
}

var errFile = bridge.DefineError[[]bridge.FileResult]("FILE", 409) // want unsupported-type

func remove(ctx context.Context, req bridge.Upload) (bridge.Empty, error) { // want unsupported-type
	return bridge.Empty{}, nil
}

func DELETE(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(remove)(w, r)
}
