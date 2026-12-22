package bridge

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"reflect"
	"strings"
	"sync"
	"testing"
	"testing/quick"
	"time"
)

func respond[Res any](res Res) *httptest.ResponseRecorder {
	return serve(Handle(func(context.Context, Empty) (Res, error) { return res, nil }), httptest.NewRequest("GET", "/", nil))
}

func encoded(t *testing.T, v any) string {
	t.Helper()
	data, err := encodeJSON(reflect.ValueOf(v))
	if err != nil {
		t.Fatal(err)
	}
	if !json.Valid(data) {
		t.Fatalf("not JSON: %s", data)
	}
	return string(data)
}

func TestResponse(t *testing.T) {
	t.Parallel()
	w := respond(item{"a", 1})
	equal(t, w.Code, 200)
	equal(t, w.Body.String(), `{"name":"a","quantity":1}`)
	equal(t, w.Header(), http.Header{"Content-Type": {"application/json"}, "Content-Length": {"25"}})

	w = respond(Empty{})
	equal(t, w.Code, 204)
	equal(t, w.Body.Len(), 0)
	equal(t, w.Header(), http.Header{})

	equal(t, respond[*item](nil).Body.String(), `null`)
	equal(t, respond[any](nil).Body.String(), `null`)
	equal(t, respond[[]item](nil).Body.String(), `[]`)
	equal(t, respond[map[string]int](nil).Body.String(), `{}`)
	equal(t, respond("").Body.String(), `""`)
}

type Lists struct {
	Slice  []string       `json:"slice"`
	Map    map[string]int `json:"map"`
	Bytes  []byte         `json:"bytes"`
	Nested [][]int        `json:"nested"`
}

type everywhere struct {
	Lists
	Pointer *Lists             `json:"pointer"`
	InMap   map[string][]int   `json:"inMap"`
	InArray [1][]int           `json:"inArray"`
	Any     any                `json:"any"`
	Omitted []int              `json:"omitted,omitempty"`
	Zero    []int              `json:"zero,omitzero"`
	ZeroObj Lists              `json:"zeroObj,omitzero"`
	NotZero []int              `json:"notZero,omitzero"`
	Raw     json.RawMessage    `json:"raw"`
	Deep    map[string]*[]*any `json:"deep"`
}

func TestNilBecomesEmpty(t *testing.T) {
	t.Parallel()
	lists := `"slice":[],"map":{},"bytes":"","nested":[[],[1]]`
	inner := Lists{Nested: [][]int{nil, {1}}}
	value := everywhere{
		Lists: inner, Pointer: &inner, InMap: map[string][]int{"a": nil},
		Any: []any{[]int(nil), map[string]any{"x": map[string]int(nil)}, inner, nil}, NotZero: []int{},
		Deep: map[string]*[]*any{"a": {ptr[any]([]int(nil)), nil}, "b": nil},
	}
	equal(t, encoded(t, value), `{`+lists+`,"pointer":{`+lists+`},"inMap":{"a":[]},"inArray":[[]],"any":[[],{"x":{}},{`+lists+
		`},null],"notZero":[],"raw":null,"deep":{"a":[[],null],"b":null}}`)
	// The value is unchanged.
	if value.Slice != nil || inner.Map != nil || value.InMap["a"] != nil || inner.Nested[0] != nil {
		t.Error("the value was modified")
	}
}

// Run with -race. Handlers may return the same data in many requests.
func TestSharedResponse(t *testing.T) {
	t.Parallel()
	shared := &everywhere{Pointer: &Lists{}, InMap: map[string][]int{"a": nil}, Any: map[string][]int{"b": nil}}
	h := Handle(func(context.Context, Empty) (*everywhere, error) { return shared, nil })
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			for range 50 {
				if w := serve(h, httptest.NewRequest("GET", "/", nil)); w.Code != 200 {
					t.Errorf("status %d", w.Code)
				}
			}
		})
	}
	wg.Wait()
}

type pointerMarshaler struct{ N int }

func (p *pointerMarshaler) MarshalJSON() ([]byte, error) { return []byte(`"custom"`), nil }

type optional struct{ set bool }

func (o optional) IsZero() bool { return !o.set }

type textKey struct{ a, b string }

func (k textKey) MarshalText() ([]byte, error) { return []byte(k.a + "-" + k.b), nil }

func TestEncodingRules(t *testing.T) {
	t.Parallel()
	type Level struct {
		Same string `json:"same"`
		Deep string `json:"deep"`
	}
	type Other struct {
		Deep string `json:"deep"`
	}
	for _, v := range []any{
		struct {
			Quoted  int64             `json:"q,string"`
			Pointer *uint8            `json:"p,string"`
			Nil     *uint8            `json:"n,string"`
			Text    string            `json:"t,string"`
			Flag    bool              `json:"f,string"`
			Float   float32           `json:"fl,string"`
			Ignored []int             `json:"i,string"`
			Time    time.Time         `json:"time,omitempty"`
			Zero    time.Time         `json:"zero,omitzero"`
			Unset   optional          `json:"unset,omitzero"`
			Set     optional          `json:"set,omitzero"`
			Addr    netip.Addr        `json:"addr"`
			Keys    map[textKey]int   `json:"keys"`
			Ints    map[int8]string   `json:"ints"`
			Money   money             `json:"money"`
			Moneys  map[string]money  `json:"moneys"`
			Raw     json.RawMessage   `json:"raw"`
			Number  json.Number       `json:"number"`
			Struct  struct{}          `json:"struct,omitempty"`
			Array   [0]int            `json:"array,omitempty"`
			Any     any               `json:"any,omitempty"`
			Skip    string            `json:"-"`
			Dash    string            `json:"-,"`
			Untag   string            `json:",omitempty"`
			Odd     string            `json:"<é.x>"`
			Arr     [2]byte           `json:"arr"`
			Iface   interface{ A() }  `json:"iface"`
			Escape  map[string]string `json:"escape"`
		}{
			Quoted: math.MaxInt64, Pointer: ptr(uint8(1)), Text: "a\"<", Flag: true, Float: 0.1, Ignored: []int{1}, Set: optional{true},
			Keys: map[textKey]int{{"b", "c"}: 1, {"a", "z"}: 2}, Ints: map[int8]string{-1: "", 10: "", 9: ""},
			Money: money{1}, Moneys: map[string]money{"a": {2}}, Raw: json.RawMessage(` {"a" : "<" } `), Number: "1.50",
			Untag: "x", Odd: "\u2028\xff", Skip: "s", Dash: "d", Escape: map[string]string{"<\n": "&"},
		},
		struct {
			Level
			*Other
			Same int `json:"same"`
		}{Level: Level{"hidden", "conflict"}, Other: &Other{"conflict"}},
		struct {
			*Level
			Name string
		}{Name: "nil embedded"},
		[]any{1e21, 1e-7, 1e20, -0.0, float32(3.4e38), uint64(math.MaxUint64), int64(math.MinInt64), nil, true, "", [2]string{}},
	} {
		want, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		equal(t, encoded(t, v), string(want))
	}

	// Unlike encoding/json, a method with a pointer receiver works for every value.
	equal(t, encoded(t, map[string]any{"a": pointerMarshaler{}, "b": []pointerMarshaler{{}}, "c": map[string]pointerMarshaler{"d": {}}}),
		`{"a":"custom","b":["custom"],"c":{"d":"custom"}}`)
}

type RandomItem struct {
	X string `json:"x,omitempty"`
	Y int64  `json:"y,string"`
}

type random struct {
	S  string            `json:"s"`
	I  int32             `json:"i,omitempty"`
	F  float64           `json:"f"`
	F3 float32           `json:"f3,omitzero"`
	B  *bool             `json:"b,omitempty"`
	L  []RandomItem      `json:"l"`
	M  map[string]uint16 `json:"m"`
	By []byte            `json:"by"`
	A  [2]*RandomItem    `json:"a"`
	RandomItem
}

// Without nil slices and maps, the output is that of encoding/json.
func TestEncodingAgreesWithStandardLibrary(t *testing.T) {
	t.Parallel()
	check := func(v random) bool {
		if v.L == nil || v.M == nil || v.By == nil {
			v.L, v.M, v.By = []RandomItem{}, map[string]uint16{}, []byte{}
		}
		want, err := json.Marshal(v)
		return err == nil && encoded(t, v) == string(want)
	}
	if err := quick.Check(check, &quick.Config{MaxCount: 500}); err != nil {
		t.Error(err)
	}
}

func TestRecursiveResponse(t *testing.T) {
	t.Parallel()
	equal(t, encoded(t, tree{Label: "a", Children: []tree{{Label: "b"}}}), `{"label":"a","children":[{"label":"b","children":[]}]}`)
	deep := &tree{}
	for range 2000 {
		deep = &tree{Parent: deep}
	}
	encoded(t, deep)
	cycle := &tree{Label: "a"}
	cycle.Parent = cycle
	problemOf(t, respond(cycle)).is(t, 500, "INTERNAL_SERVER_ERROR")
}

func TestResponseThatCannotBeEncoded(t *testing.T) {
	t.Parallel()
	for _, v := range []any{math.NaN(), math.Inf(1), make(chan int), map[float64]int{1: 1}, json.RawMessage("{"), func() {}} {
		problemOf(t, respond(v)).is(t, 500, "INTERNAL_SERVER_ERROR")
	}
}

func TestResponseMeta(t *testing.T) {
	t.Parallel()
	shared := &http.Cookie{Name: "a", Value: "1"}
	h := Handle(func(ctx context.Context, _ Empty) ([]int, error) {
		res := Response(ctx)
		res.Status(201)
		res.Header().Set("X-Seen", Request(ctx).Header.Get("X-Id"))
		res.Header().Add("Vary", "Cookie")
		res.Header().Set("Content-Type", "text/html")
		res.Header().Set("Content-Length", "1")
		res.SetCookie(shared)
		res.SetCookie(&http.Cookie{Name: "b", Value: "2", Path: "/x", HttpOnly: true})
		return nil, nil
	})
	r := httptest.NewRequest("GET", "/", nil)
	r.Header.Set("X-Id", "7")
	w := httptest.NewRecorder()
	w.Header().Set("Set-Cookie", "outer=0")
	h.ServeHTTP(w, r)
	equal(t, w.Code, 201)
	equal(t, w.Body.String(), "[]")
	equal(t, w.Header(), http.Header{
		"X-Seen": {"7"}, "Vary": {"Cookie"}, "Content-Type": {"application/json"}, "Content-Length": {"2"},
		"Set-Cookie": {"outer=0", "a=1; Path=/", "b=2; Path=/x; HttpOnly"},
	})
	equal(t, shared.Path, "") // the cookie of the handler is unchanged
}

func TestResponseMetaIsDroppedOnError(t *testing.T) {
	t.Parallel()
	for _, fail := range []func() (any, error){
		func() (any, error) { return nil, NotFound("no") },
		func() (any, error) { panic("boom") },
		func() (any, error) { return math.NaN(), nil },
	} {
		w := serve(Handle(func(ctx context.Context, _ Empty) (any, error) {
			Response(ctx).Status(201)
			Response(ctx).Header().Set("X-A", "1")
			Response(ctx).SetCookie(&http.Cookie{Name: "a", Value: "1"})
			return fail()
		}), httptest.NewRequest("GET", "/", nil))
		if w.Code < 400 || w.Header().Get("X-A") != "" || w.Header().Get("Set-Cookie") != "" {
			t.Errorf("got %d %v", w.Code, w.Header())
		}
	}
}

func respondWithStatus[Res any](status int, res Res) *httptest.ResponseRecorder {
	return serve(Handle(func(ctx context.Context, _ Empty) (Res, error) {
		Response(ctx).Status(status)
		Response(ctx).Header().Set("X-A", "1")
		return res, nil
	}), httptest.NewRequest("GET", "/", nil))
}

func TestStatus(t *testing.T) {
	t.Parallel()
	for _, status := range []int{200, 201, 202, 206, 299} {
		equal(t, respondWithStatus(status, 1).Code, status)
	}
	// Empty is always 204. The client expects JSON with every other status.
	for _, status := range []int{200, 202, 204, 205} {
		w := respondWithStatus(status, Empty{})
		equal(t, w.Code, 204)
		equal(t, w.Body.Len(), 0)
		equal(t, w.Header(), http.Header{"X-A": {"1"}})
	}
	for _, status := range []int{0, 100, 199, 300, 302, 404, 500, 1000} {
		problemOf(t, respondWithStatus(status, 1)).is(t, 500, "INTERNAL_SERVER_ERROR")
		problemOf(t, respondWithStatus(status, Empty{})).is(t, 500, "INTERNAL_SERVER_ERROR")
	}
	// These have no body, so the client would miss the result.
	problemOf(t, respondWithStatus(204, 1)).is(t, 500, "INTERNAL_SERVER_ERROR")
	problemOf(t, respondWithStatus[*int](205, nil)).is(t, 500, "INTERNAL_SERVER_ERROR")
}

func TestInvalidCookie(t *testing.T) {
	t.Parallel()
	w := serve(Handle(func(ctx context.Context, _ Empty) (Empty, error) {
		Response(ctx).SetCookie(&http.Cookie{Name: "a b"})
		return Empty{}, nil
	}), httptest.NewRequest("GET", "/", nil))
	equal(t, w.Code, 500)
}

func TestContextOutsideOfHandler(t *testing.T) {
	t.Parallel()
	for name, f := range map[string]func(){
		"bridge.Request":  func() { Request(context.Background()) },
		"bridge.Response": func() { Response(context.Background()) },
	} {
		func() {
			defer func() {
				if text, _ := recover().(string); !strings.Contains(text, name) {
					t.Errorf("%s: %q", name, text)
				}
			}()
			f()
		}()
	}
}

type pointerZero struct{ N int }

func (p *pointerZero) IsZero() bool { return p.N == 1 }

func TestOmitzeroAgreesWithStandardLibrary(t *testing.T) {
	t.Parallel()
	type fields struct {
		Pointer   *optional      `json:"pointer,omitzero"`
		Receiver  pointerZero    `json:"receiver,omitzero"`
		Interface zeroer         `json:"interface,omitzero"`
		Any       any            `json:"any,omitzero"`
		Plain     *int           `json:"plain,omitzero"`
		InMap     map[string]int `json:"inMap,omitzero"`
	}
	for _, v := range []fields{
		{},
		{Pointer: &optional{}, Receiver: pointerZero{1}, Interface: (*pointerZero)(nil), Any: (*int)(nil), Plain: ptr(0)},
		{Pointer: &optional{true}, Receiver: pointerZero{2}, Interface: optional{true}, Any: 0, InMap: map[string]int{}},
		{Interface: optional{}},
	} {
		want, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		equal(t, encoded(t, v), string(want))
		equal(t, encoded(t, &v), string(want))
	}
}
