package bridge

import (
	"context"
	"errors"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
)

type address struct {
	City string `json:"city" validate:"min=2"`
	Geo  *struct {
		Lat float64 `json:"lat" validate:"max=90"`
	} `json:"geo"`
}

type Trace struct {
	TraceID string `json:"traceId" validate:"len=4"`
}

type validated struct {
	ID   string   `path:"id" json:"wrong" validate:"uuid"`
	Tags []string `query:"tags,omitempty" validate:"omitempty,max=2,dive,min=2"`
	Sort string   `query:"sort" validate:"oneof=new old"`
	Page *int     `query:"page" validate:"omitempty,min=1"`
	Body struct {
		Trace
		Title  string            `json:"title" validate:"min=3,max=5"`
		Home   address           `json:"home"`
		Past   []address         `json:"past" validate:"dive"`
		Grid   [][]int           `json:"grid" validate:"dive,dive,max=9"`
		Labels map[string]string `json:"labels" validate:"dive,keys,max=8,endkeys,min=1"`
		Odd    int               `json:"a.b[0]" validate:"max=1"`
		Either string            `json:"either" validate:"len=0|min=3"`
		Body   string            `json:",omitempty" validate:"omitempty,min=3"`
		Shared string            `json:"shared" query:"other" validate:"max=1"`
	}
}

const uuid = "123e4567-e89b-12d3-a456-426614174000"

func validatedRequest(t *testing.T, target, body string) string {
	t.Helper()
	r := nextRequest(t, "PUT", "/api/[id]", target, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	w := serve(Handle(func(context.Context, validated) (string, error) { return "ok", nil }), r)
	if w.Code == 200 {
		return "ok"
	}
	var out []string
	for _, i := range problemOf(t, w).issues(t) {
		out = append(out, i.Path)
	}
	return strings.Join(out, " ")
}

func TestValidateTags(t *testing.T) {
	t.Parallel()
	valid := `{"traceId":"abcd","title":"éé😀","home":{"city":"ab","geo":null},"past":[],"grid":[],"labels":{"k":"v"},"a.b[0]":0,"either":"","shared":""}`
	equal(t, validatedRequest(t, "/api/"+uuid+"?sort=new", valid), "ok")
	equal(t, validatedRequest(t, "/api/"+uuid+"?sort=new&page=1&tags=ab&tags=cd", valid), "ok")

	// Everything is reported at once, with the names that the client uses.
	equal(t, validatedRequest(t, "/api/x?sort=x&page=0&tags=ab&tags=c", `{"traceId":"","title":"abcdef","home":{"city":"","geo":{"lat":91}},
		"past":[{"city":"ok"},{"city":""}],"grid":[[1],[1,10]],"labels":{"a.b][c":""},"a.b[0]":2,"either":"a","Body":"x","shared":"xx"}`),
		"id tags.1 sort page body.traceId body.title body.home.city body.home.geo.lat body.past.1.city body.grid.1.1"+
			" body.labels.a.b.c body.a.b[0] body.either body.Body body.shared")

	// The structure is checked first. The tags are not checked if it is wrong.
	equal(t, validatedRequest(t, "/api/x?sort=x", `{}`),
		"body.traceId body.title body.home body.past body.grid body.labels body.a.b[0] body.either body.shared")
}

func TestUUIDIsLowercase(t *testing.T) {
	t.Parallel()
	type req struct {
		ID string `query:"id" validate:"uuid"`
	}
	capture[req](t, httptest.NewRequest("GET", "/?id="+uuid, nil))
	reject[req](t, httptest.NewRequest("GET", "/?id="+strings.ToUpper(uuid), nil)).paths(t, "id")
}

func TestOmitemptyRule(t *testing.T) {
	t.Parallel()
	type body struct {
		S string   `json:"s" validate:"omitempty,min=3"`
		P *string  `json:"p" validate:"omitempty,min=3"`
		L []string `json:"l" validate:"omitempty,min=1"`
	}
	rejectBody[body](t, `{"s":"","p":"","l":[]}`).paths(t, "body.p", "body.l")
	rejectBody[body](t, `{"s":"a","p":null,"l":["a"]}`).paths(t, "body.s")
}

type limited struct {
	N int `json:"n" validate:"max=1"`
}

func TestValidateBodyWithoutStruct(t *testing.T) {
	t.Parallel()
	type req struct {
		Body []limited `validate:"min=1,dive"`
	}
	reject[req](t, jsonRequest("POST", "/", `[]`)).paths(t, "body")
	reject[req](t, jsonRequest("POST", "/", `[{"n":1},{"n":2}]`)).paths(t, "body.1.n")
}

type positivePage struct {
	Page int `query:"page" validate:"min=1"`
}

type generic[T any] struct {
	positivePage
	*Embedded
	Body T
}

func TestValidateNamesOfGenericAndEmbedded(t *testing.T) {
	t.Parallel()
	reject[generic[limited]](t, jsonRequest("POST", "/?page=0&hint=x", `{"n":2}`)).paths(t, "page", "hint", "body.n")
	reject[struct {
		positivePage
		Body limited
	}](t, jsonRequest("POST", "/?page=0", `{"n":2}`)).paths(t, "page", "body.n")
}

// Path, query, and body also give the order of issues from tags, whatever the order in the struct.
func TestValidateOrder(t *testing.T) {
	t.Parallel()
	type req struct {
		Body limited
		Q    int `query:"q" validate:"max=1"`
		ID   int `path:"id" validate:"max=1"`
	}
	r := nextRequest(t, "POST", "/api/[id]", "/api/2?q=2", strings.NewReader(`{"n":2}`))
	r.Header.Set("Content-Type", "application/json")
	reject[req](t, r).paths(t, "id", "q", "body.n")
}

func TestUnknownRuleIsInternalError(t *testing.T) {
	t.Parallel()
	reject[struct {
		Q string `query:"q" validate:"nope"`
	}](t, httptest.NewRequest("GET", "/?q=1", nil)).is(t, 500, "INTERNAL_SERVER_ERROR")
}

type between struct {
	Min int `query:"min" validate:"min=0"`
	Max int `query:"max"`
}

func (b between) Validate() error {
	switch {
	case b.Max == 99:
		return fmt.Errorf("checking: %w", Conflict("taken"))
	case b.Max == 98:
		panic("boom")
	case b.Min > b.Max:
		return errors.New("min must not be greater than max")
	}
	return nil
}

func TestValidateMethod(t *testing.T) {
	t.Parallel()
	equal(t, capture[between](t, httptest.NewRequest("GET", "/?min=1&max=2", nil)), between{1, 2})
	equal(t, reject[between](t, httptest.NewRequest("GET", "/?min=3&max=2", nil)).issues(t),
		[]issue{{Path: "", Message: "min must not be greater than max"}})
	// Only called if the tags are fine.
	reject[between](t, httptest.NewRequest("GET", "/?min=-1&max=-2", nil)).paths(t, "min")
	reject[between](t, httptest.NewRequest("GET", "/?min=1&max=99", nil)).is(t, 409, "CONFLICT")
	reject[between](t, httptest.NewRequest("GET", "/?min=1&max=98", nil)).is(t, 500, "INTERNAL_SERVER_ERROR")
}

func TestRequiredEmbeddedPointer(t *testing.T) {
	t.Parallel()
	type req struct {
		*OptionalPaging `validate:"required"`
	}
	reject[req](t, httptest.NewRequest("GET", "/", nil)).paths(t, "")
	capture[req](t, httptest.NewRequest("GET", "/?page=1", nil))
}

type OptionalPaging struct {
	Page int `query:"page"`
}
