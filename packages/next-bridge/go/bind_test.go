package bridge

import (
	"net/http/httptest"
	"net/netip"
	"testing"
	"time"
)

type color string

type everyScalar struct {
	S   string    `query:"s"`
	C   color     `query:"c"`
	B   bool      `query:"b"`
	I   int       `query:"i"`
	I8  int8      `query:"i8"`
	I16 int16     `query:"i16"`
	I32 int32     `query:"i32"`
	I64 int64     `query:"i64"`
	U   uint      `query:"u"`
	U8  uint8     `query:"u8"`
	U16 uint16    `query:"u16"`
	U32 uint32    `query:"u32"`
	U64 uint64    `query:"u64"`
	F32 float32   `query:"f32"`
	F64 float64   `query:"f64"`
	T   time.Time `query:"t"`
}

func TestQueryScalars(t *testing.T) {
	t.Parallel()
	r := httptest.NewRequest("GET", "/?s=a+b%26&c=red&b=true&i=-1&i8=-128&i16=1&i32=2&i64=9223372036854775807"+
		"&u=1&u8=255&u16=2&u32=3&u64=18446744073709551615&f32=1.5&f64=-1e-7&t=2026-01-02T03:04:05Z&unknown=1", nil)
	equal(t, capture[everyScalar](t, r), everyScalar{
		"a b&", "red", true, -1, -128, 1, 2, 9223372036854775807, 1, 255, 2, 3, 18446744073709551615, 1.5, -1e-7,
		time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC),
	})
}

func TestQueryScalarsMissing(t *testing.T) {
	t.Parallel()
	reject[everyScalar](t, httptest.NewRequest("GET", "/", nil)).
		paths(t, "s", "c", "b", "i", "i8", "i16", "i32", "i64", "u", "u8", "u16", "u32", "u64", "f32", "f64", "t")
}

func TestQueryScalarsInvalid(t *testing.T) {
	t.Parallel()
	// Everything but the two strings is wrong. An empty value is there, but only valid for a string.
	r := httptest.NewRequest("GET", "/?s=&c=&b=1&i=1.5&i8=128&i16=x&i32=0x1&i64=9223372036854775808"+
		"&u=-1&u8=256&u16=%2B1&u32=1_0&u64=&f32=1e39&f64=NaN&t=today", nil)
	reject[everyScalar](t, r).
		paths(t, "b", "i", "i8", "i16", "i32", "i64", "u", "u8", "u16", "u32", "u64", "f32", "f64", "t")
}

func TestQueryOptional(t *testing.T) {
	t.Parallel()
	type req struct {
		Page  *int      `query:"page"`
		Sort  string    `query:"sort,omitempty"`
		Since time.Time `query:"since,omitzero"`
	}
	equal(t, capture[req](t, httptest.NewRequest("GET", "/", nil)), req{})
	equal(t, capture[req](t, httptest.NewRequest("GET", "/?page=0&sort=", nil)), req{Page: ptr(0)})
	// The first value of a repeated key counts.
	equal(t, capture[req](t, httptest.NewRequest("GET", "/?page=1&page=x", nil)), req{Page: ptr(1)})
	// null cannot be expressed in a URL.
	reject[req](t, httptest.NewRequest("GET", "/?page=null", nil)).paths(t, "page")
}

func TestQueryArrays(t *testing.T) {
	t.Parallel()
	type req struct {
		Tags     []string     `query:"tags"`
		IDs      []int32      `query:"ids,omitempty"`
		Pointer  *[]string    `query:"pointer"`
		Address  []netip.Addr `query:"address"`
		Elements []*bool      `query:"elements,omitempty"`
	}
	// A missing required array is empty, an optional one is nil.
	equal(t, capture[req](t, httptest.NewRequest("GET", "/", nil)), req{Tags: []string{}, Address: []netip.Addr{}})
	equal(t, capture[req](t, httptest.NewRequest("GET", "/?tags=a&ids=1&tags=&ids=2&pointer=x&address=::1&elements=true", nil)), req{
		Tags: []string{"a", ""}, IDs: []int32{1, 2}, Pointer: &[]string{"x"},
		Address: []netip.Addr{netip.IPv6Loopback()}, Elements: []*bool{ptr(true)},
	})
	reject[req](t, httptest.NewRequest("GET", "/?ids=1&ids=x&ids=3&ids=&address=y", nil)).paths(t, "ids.1", "ids.3", "address.0")
}

type paging struct {
	Page int `query:"page"`
}

type Embedded struct {
	Hint string `query:"hint" json:"hint" validate:"omitempty,min=3"`
}

func TestEmbeddedInputs(t *testing.T) {
	t.Parallel()
	type req struct {
		paging
		*Embedded
		ID string `path:"id"`
	}
	r := nextRequest(t, "GET", "/api/[id]", "/api/7?page=2", nil)
	equal(t, capture[req](t, r), req{paging: paging{2}, ID: "7"})
	r = nextRequest(t, "GET", "/api/[id]", "/api/7?page=2&hint=long", nil)
	equal(t, capture[req](t, r), req{paging: paging{2}, Embedded: &Embedded{Hint: "long"}, ID: "7"})
}

// The parser must agree with URLSearchParams, which the TypeScript SDK uses.
func TestParseQuery(t *testing.T) {
	t.Parallel()
	for raw, want := range map[string]map[string][]string{
		"":                    {},
		"&&a":                 {"a": {""}},
		"a=1;b=2&a=x%3By":     {"a": {"1;b=2", "x;y"}},
		"a=%zz&b=%4&c=%&d=%C": {"a": {"%zz"}, "b": {"%4"}, "c": {"%"}, "d": {"%C"}},
		"a=b=c&%61=+%2B":      {"a": {"b=c", " +"}},
		"a=%ff&b=é%C3%A9":     {"a": {"\uFFFD"}, "b": {"éé"}},
		"a=%+1&b=%-1":         {"a": {"% 1"}, "b": {"%-1"}},
	} {
		equal(t, parseQuery(raw), want)
	}
}

func TestPathParam(t *testing.T) {
	t.Parallel()
	type req struct {
		ID     string `path:"id"`
		Number int32  `path:"number"`
	}
	r := nextRequest(t, "GET", "/api/[id]/x/[number]", "/api/a%2Fb%20c/x/12/", nil)
	equal(t, capture[req](t, r), req{"a/b c", 12})
	reject[req](t, nextRequest(t, "GET", "/api/[id]/x/[number]", "/api/a/x/y", nil)).paths(t, "number")
	// The folder has no such parameter. A handler must not run with an empty ID.
	reject[req](t, nextRequest(t, "GET", "/api/[other]", "/api/1", nil)).paths(t, "id", "number")
}

func TestCatchAll(t *testing.T) {
	t.Parallel()
	type req struct {
		Path []string `path:"path"`
	}
	for _, c := range []struct {
		pattern, target string
		want            []string
	}{
		{"/api/files/[...path]", "/api/files/a", []string{"a"}},
		{"/api/files/[...path]", "/api/files/a/b/c?x=/y", []string{"a", "b", "c"}},
		{"/api/files/[...path]", "/api/files/a%2Fb/c", []string{"a/b", "c"}},
		{"/api/files/[...path]", "/api/files/a/b%2Fc", []string{"a", "b/c"}},
		{"/api/files/[...path]", "/api/files/%2e%2e%2Fa", []string{"../a"}},
		{"/api/files/[...path]", "/api/files/%2F", []string{"/"}},
		{"/api/files/[...path]", "/api/files/%2F/%2F%2F", []string{"/", "//"}},
		{"/api/files/[...path]", "/api/files/a/b/", []string{"a", "b"}},
		{"/api/files/[...path]", "/api/files/api/files/files", []string{"api", "files", "files"}},
		{"/api/files/[...path]", "/api/files/files%2Ffiles/files", []string{"files/files", "files"}},
		{"/api/files/[...path]", "/api/files/%E2%9C%93%20x/a+b%25", []string{"✓ x", "a+b%"}},
		{"/api/files/[...path]", "/api/files/_NEXTSEP_(.)a/b", []string{"(.)a", "b"}},
		{"/docs/api/[id]/[...path]", "/docs/api/a%2Fb/a/b", []string{"a", "b"}},
		{"/api/docs/[[...path]]", "/api/docs", []string{}},
		{"/api/docs/[[...path]]", "/api/docs/", []string{}},
		{"/api/docs/[[...path]]", "/api/docs/docs", []string{"docs"}},
	} {
		equal(t, capture[req](t, nextRequest(t, "GET", c.pattern, c.target, nil)).Path, c.want)
	}

	type numbers struct {
		Path []int `path:"path"`
	}
	reject[numbers](t, nextRequest(t, "GET", "/api/[...path]", "/api/1/x", nil)).paths(t, "path.1")
}

// The URL is not the one that Next matched. It should still give the segments.
func TestCatchAllWithOtherURL(t *testing.T) {
	t.Parallel()
	r := httptest.NewRequest("GET", "/alias", nil)
	r.SetPathValue("path", "a/b")
	equal(t, catchAll(r, "path"), []string{"a", "b"})
}

func TestPlansAreCached(t *testing.T) {
	t.Parallel()
	type req struct {
		ID   string `path:"id"`
		Body struct{ Name string }
	}
	if requestPlanOf(typeOf[req]()) != requestPlanOf(typeOf[req]()) || infoOf(typeOf[req]()) != infoOf(typeOf[req]()) {
		t.Error("the plan is built again")
	}
}
