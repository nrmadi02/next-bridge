package bridge

import (
	"encoding/json"
	"fmt"
	"math/big"
	"net/http/httptest"
	"net/netip"
	"reflect"
	"strings"
	"testing"
	"time"
)

type withBody[T any] struct{ Body T }

func decodeBody[T any](t *testing.T, body string) T {
	t.Helper()
	return capture[withBody[T]](t, jsonRequest("POST", "/", body)).Body
}

func rejectBody[T any](t *testing.T, body string) problem {
	t.Helper()
	return reject[withBody[T]](t, jsonRequest("POST", "/", body))
}

type item struct {
	Name     string `json:"name"`
	Quantity int32  `json:"quantity"`
}

type order struct {
	Items  []item          `json:"items"`
	Owner  *item           `json:"owner"`
	Extra  item            `json:"extra,omitempty"`
	ByName map[string]item `json:"byName,omitempty"`
}

func TestRequiredFieldsAreRecursive(t *testing.T) {
	t.Parallel()
	// Presence counts, not the value.
	equal(t, decodeBody[order](t, ` { "items" : [ { "name" : "" , "quantity" : 0 } ] , "unknown" : [{"a":[1]},"]}"] } `),
		order{Items: []item{{}}})
	equal(t, decodeBody[order](t, `{"items":[],"owner":null}`), order{Items: []item{}})

	rejectBody[order](t, `{}`).paths(t, "body.items")
	rejectBody[order](t, `{"items":null}`).paths(t, "body.items")
	rejectBody[order](t, `{"items":[],"extra":null}`).paths(t, "body.extra")
	// All at once, in the order of the struct.
	rejectBody[order](t, `{"byName":{"a.b":{"name":1}},"extra":{},"owner":{"quantity":null},"items":[{"name":"a","quantity":1},{"quantity":"2"},null,[]]}`).
		paths(t, "body.items.1.name", "body.items.1.quantity", "body.items.2", "body.items.3",
			"body.owner.name", "body.owner.quantity", "body.extra.name", "body.extra.quantity",
			"body.byName.a.b.name", "body.byName.a.b.quantity")
}

func TestBodyIsReportedAfterPathAndQuery(t *testing.T) {
	t.Parallel()
	type req struct {
		Body  item
		Query int `query:"q"`
		ID    int `path:"id"`
	}
	r := nextRequest(t, "POST", "/api/[id]", "/api/x?q=y", strings.NewReader(`{"name":"a"}`))
	r.Header.Set("Content-Type", "application/json")
	reject[req](t, r).paths(t, "id", "q", "body.quantity")
	// A body that cannot be parsed is reported alone.
	r = nextRequest(t, "POST", "/api/[id]", "/api/x?q=y", strings.NewReader(`{`))
	r.Header.Set("Content-Type", "application/json")
	reject[req](t, r).is(t, 400, "BAD_REQUEST")
}

func TestBodySyntax(t *testing.T) {
	t.Parallel()
	for _, body := range []string{
		"{", `{"name":"a","quantity":1}x`, `{"name":"a","quantity":1}{}`, `{"name":'a'}`, `[1,]`, " ", "\n", "NaN",
		`{"name":"a","quantity":01}`, `{"unknown":}`, strings.Repeat("[", 20000) + strings.Repeat("]", 20000),
		// A byte order mark, alone and before a valid body.
		"\xEF\xBB\xBF", "\xEF\xBB\xBF" + `{"name":"a","quantity":1}`,
	} {
		p := rejectBody[item](t, body)
		p.is(t, 400, "BAD_REQUEST")
		if p.Data != nil {
			t.Errorf("unexpected data %s", p.Data)
		}
	}
}

func TestEmptyBody(t *testing.T) {
	t.Parallel()
	// An empty body is a missing field, whatever the content type.
	for _, contentType := range []string{"", "text/plain", "application/json"} {
		request := func() *withBody[*item] {
			r := httptest.NewRequest("POST", "/", nil)
			r.Header.Set("Content-Type", contentType)
			reject[withBody[item]](t, r).paths(t, "body")
			r = httptest.NewRequest("POST", "/", nil)
			r.Header.Set("Content-Type", contentType)
			return ptr(capture[withBody[*item]](t, r))
		}
		if got := request().Body; got != nil {
			t.Errorf("got %v", got)
		}
	}
	rejectBody[any](t, "").paths(t, "body")
	if got := decodeBody[*item](t, "null"); got != nil {
		t.Errorf("got %v", got)
	}
	rejectBody[item](t, "null").paths(t, "body")
	rejectBody[item](t, "[]").paths(t, "body")
	rejectBody[*item](t, "{}").paths(t, "body.name", "body.quantity")
	rejectBody[[]item](t, `[{"name":"a"}]`).paths(t, "body.0.quantity")
}

func TestPropertyNamesAreCaseSensitive(t *testing.T) {
	t.Parallel()
	rejectBody[item](t, `{"Name":"a","QUANTITY":1}`).paths(t, "body.name", "body.quantity")
	equal(t, decodeBody[item](t, `{"NAME":5,"name":"a","\u0071uantity":1,"Quantity":null}`), item{"a", 1})
}

func TestLastDuplicateWins(t *testing.T) {
	t.Parallel()
	equal(t, decodeBody[item](t, `{"name":1,"name":"a","quantity":1,"quantity":2}`), item{"a", 2})
	rejectBody[item](t, `{"name":"a","name":1,"quantity":1}`).paths(t, "body.name")
	// Nothing of an overwritten object or map remains.
	rejectBody[order](t, `{"items":[],"extra":{"name":"a","quantity":1},"extra":{"name":"b"}}`).paths(t, "body.extra.quantity")
	equal(t, decodeBody[map[string]map[string]int](t, `{"a":{"x":1},"b":{"x":""},"a":{"y":2},"b":{}}`),
		map[string]map[string]int{"a": {"y": 2}, "b": {}})
	rejectBody[map[string]int](t, `{"a":1,"b":"","a":""}`).paths(t, "body.b", "body.a")
}

type numbers struct {
	I8  int8    `json:"i8"`
	I64 int64   `json:"i64"`
	U8  uint8   `json:"u8"`
	U64 uint64  `json:"u64"`
	F32 float32 `json:"f32"`
	F64 float64 `json:"f64"`
}

func TestNumbers(t *testing.T) {
	t.Parallel()
	equal(t, decodeBody[numbers](t, `{"i8":-128,"i64":-9223372036854775808,"u8":255,"u64":18446744073709551615,"f32":0.1,"f64":1e308}`),
		numbers{-128, -9223372036854775808, 255, 18446744073709551615, 0.1, 1e308})
	// The same number for JavaScript, so it must not matter how it is written.
	equal(t, decodeBody[numbers](t, `{"i8":1.0,"i64":1e3,"u8":-0,"u64":2.50e1,"f32":1,"f64":2}`), numbers{1, 1000, 0, 25, 1, 2})

	all := []string{"body.i8", "body.i64", "body.u8", "body.u64", "body.f32", "body.f64"}
	rejectBody[numbers](t, `{"i8":128,"i64":9223372036854775808,"u8":-1,"u64":18446744073709551616,"f32":1e39,"f64":1e309}`).paths(t, all...)
	rejectBody[numbers](t, `{"i8":1.5,"i64":1e30,"u8":256,"u64":1e999999999,"f32":"1","f64":true}`).paths(t, all...)
	rejectBody[numbers](t, `{"i8":"1","i64":false,"u8":[1],"u64":{},"f32":null,"f64":[]}`).paths(t, all...)
}

func TestQuotedFields(t *testing.T) {
	t.Parallel()
	type quoted struct {
		ID      int64   `json:"id,string"`
		Pointer *uint8  `json:"pointer,string"`
		Flag    bool    `json:"flag,string"`
		Ratio   float64 `json:"ratio,string"`
		Text    string  `json:"text,string"`
	}
	all := []string{"body.id", "body.pointer", "body.flag", "body.ratio", "body.text"}
	equal(t, decodeBody[quoted](t, `{"id":"9007199254740993","pointer":"1","flag":"true","ratio":"1.5","text":"\"a\""}`),
		quoted{9007199254740993, ptr(uint8(1)), true, 1.5, "a"})
	equal(t, decodeBody[quoted](t, `{"id":"1","pointer":null,"flag":"false","ratio":"0","text":"\"\""}`), quoted{ID: 1})
	rejectBody[quoted](t, `{"id":1,"pointer":"256","flag":true,"ratio":"","text":"a"}`).paths(t, all...)
	rejectBody[quoted](t, `{"id":" 1","pointer":"null","flag":"True","ratio":"Inf","text":"\"a\"b"}`).paths(t, all...)
}

type money struct{ cents int }

func (m money) MarshalJSON() ([]byte, error) { return fmt.Appendf(nil, `{"cents": %d}`, m.cents), nil }

func (m *money) UnmarshalJSON(b []byte) error {
	if string(b) == "null" {
		m.cents = -1
		return nil
	}
	return json.Unmarshal(b, &m.cents)
}

type special struct {
	Any    any             `json:"any"`
	Raw    json.RawMessage `json:"raw"`
	Money  money           `json:"money"`
	Time   time.Time       `json:"time"`
	Text   netip.Addr      `json:"text"`
	Bytes  []byte          `json:"bytes"`
	Big    *big.Int        `json:"big"`
	Number json.Number     `json:"number"`
	Array  [2]int          `json:"array"`
	Color  color           `json:"color"`
	Keys   map[color]bool  `json:"keys"`
}

func TestSpecialTypes(t *testing.T) {
	t.Parallel()
	got := decodeBody[special](t, `{"any":{"a":[1]},"raw":[1, 2],"money":5,"time":"2026-01-02T03:04:05+07:00","text":"127.0.0.1",
		"bytes":"aGk=","big":123456789012345678901234567890,"number":1.50,"array":[1,2],"color":"red","keys":{"red":true}}`)
	if !got.Time.Equal(time.Date(2026, 1, 1, 20, 4, 5, 0, time.UTC)) {
		t.Errorf("time %v", got.Time)
	}
	got.Time = time.Time{}
	n, _ := new(big.Int).SetString("123456789012345678901234567890", 10)
	equal(t, got, special{
		Any: map[string]any{"a": []any{1.0}}, Raw: json.RawMessage("[1, 2]"), Money: money{5}, Text: netip.MustParseAddr("127.0.0.1"),
		Bytes: []byte("hi"), Big: n, Number: "1.50", Array: [2]int{1, 2}, Color: "red", Keys: map[color]bool{"red": true},
	})

	rejectBody[special](t, `{"money":"x","time":"today","text":"x","bytes":"!","big":"x","number":true,"array":[1],"color":1,"keys":[]}`).
		paths(t, "body.any", "body.raw", "body.money", "body.time", "body.text", "body.bytes", "body.big", "body.number", "body.array", "body.color", "body.keys")
	rejectBody[special](t, `{"any":1,"raw":1,"money":1,"time":1,"text":1,"bytes":[104],"number":1,"array":[1,2,3],"color":[],"keys":{"red":1}}`).
		paths(t, "body.time", "body.text", "body.bytes", "body.array", "body.color", "body.keys.red")
}

// The type of these fields in TypeScript is `unknown`, which includes null.
func TestNullForUnknown(t *testing.T) {
	t.Parallel()
	type unknown struct {
		Any   any             `json:"any"`
		Raw   json.RawMessage `json:"raw"`
		Money money           `json:"money"`
	}
	equal(t, decodeBody[unknown](t, `{"any":null,"raw":null,"money":null}`), unknown{Raw: json.RawMessage("null"), Money: money{-1}})
	rejectBody[unknown](t, `{}`).paths(t, "body.any", "body.raw", "body.money")
	type known struct {
		Time   time.Time      `json:"time"`
		Text   netip.Addr     `json:"text"`
		Bytes  []byte         `json:"bytes"`
		Number json.Number    `json:"number"`
		Map    map[string]int `json:"map"`
	}
	rejectBody[known](t, `{"time":null,"text":null,"bytes":null,"number":null,"map":null}`).
		paths(t, "body.time", "body.text", "body.bytes", "body.number", "body.map")
}

func TestEmbeddedStructs(t *testing.T) {
	t.Parallel()
	type base struct {
		ID   string `json:"id"`
		Kind string `json:"kind"`
	}
	type Extra struct {
		Hint  string `json:"hint"`
		Other *int   `json:"other"`
	}
	type body struct {
		base
		*Extra
		Kind int `json:"kind"`
	}
	equal(t, decodeBody[body](t, `{"id":"a","kind":1}`), body{base: base{ID: "a"}, Kind: 1})
	equal(t, decodeBody[body](t, `{"id":"a","kind":1,"hint":"x"}`), body{base: base{ID: "a"}, Extra: &Extra{Hint: "x"}, Kind: 1})
	rejectBody[body](t, `{"hint":null}`).paths(t, "body.id", "body.hint", "body.kind")
}

type tree struct {
	Label    string `json:"label"`
	Children []tree `json:"children"`
	Parent   *tree  `json:"parent,omitempty"`
}

func TestRecursiveType(t *testing.T) {
	t.Parallel()
	equal(t, decodeBody[tree](t, `{"label":"a","children":[{"label":"b","children":[]}]}`),
		tree{Label: "a", Children: []tree{{Label: "b", Children: []tree{}}}})
	rejectBody[tree](t, `{"label":"a","children":[{"label":"b","children":[{"children":[]}]}]}`).paths(t, "body.children.0.children.0.label")
}

func TestIssuesAreLimited(t *testing.T) {
	t.Parallel()
	many := strings.TrimSuffix(strings.Repeat(`0,`, 3000), ",")
	if got := len(rejectBody[[]string](t, "["+many+"]").issues(t)); got != maxIssues {
		t.Errorf("got %d issues", got)
	}
	// Overwritten issues do not use up the limit.
	rejectBody[order](t, `{"items":[`+many+`],"items":[1]}`).paths(t, "body.items.0")
}

func TestUnsupportedTypes(t *testing.T) {
	t.Parallel()
	for name, p := range map[string]problem{
		"channel":   rejectBody[struct{ C chan int }](t, `{"C":1}`),
		"interface": rejectBody[struct{ C fmt.Stringer }](t, `{"C":1}`),
		"map key":   rejectBody[map[int]string](t, `{"1":"a"}`),
		"form": reject[struct {
			F string `form:"f"`
		}](t, jsonRequest("POST", "/", "{}")),
		"no struct": reject[string](t, jsonRequest("POST", "/", "{}")),
	} {
		if p.Status != 500 {
			t.Errorf("%s: status %d", name, p.Status)
		}
	}
}

// For input without surprises, the decoder must agree with encoding/json.
func FuzzDecode(f *testing.F) {
	for _, seed := range []string{
		`{"any":{"a":[1]},"raw":[1, 2],"money":5,"time":"2026-01-02T03:04:05Z","text":"::1","bytes":"aGk=","big":1,"number":1.50,"array":[1,2],"color":"r\u00e9\ud83d\ude00\ud800","keys":{"a":true,"a":false}}`,
		`{"any":null,"raw":" \\\" ","money":null,"text":"","bytes":""}`, `{}`, ` [ ] `, `{"array":[1,2,3],"array":[]}`, `null`, "{\"color\":\"\xff\"}",
	} {
		f.Add([]byte(seed))
	}
	names := []string{"any", "raw", "money", "time", "text", "bytes", "big", "number", "array", "color", "keys"}
	f.Fuzz(func(t *testing.T, data []byte) {
		if !json.Valid(data) {
			return
		}
		var got, want special
		d := decoder{data: data, path: []segment{{name: "body"}}}
		issues := d.value(reflect.ValueOf(&got).Elem(), false)
		if rest := strings.TrimSpace(string(data[d.pos:])); rest != "" {
			t.Fatalf("%q was not read", rest)
		}
		if len(issues) > 0 {
			return
		}
		// Duplicates, letter case, and the notation of integers differ on purpose.
		for _, name := range names {
			quoted := `"` + name + `"`
			if !strings.Contains(string(data), quoted) || strings.Count(strings.ToLower(string(data)), quoted) != 1 {
				return
			}
		}
		if err := json.Unmarshal(data, &want); err == nil && !reflect.DeepEqual(got, want) {
			t.Errorf("got  %#v\nwant %#v", got, want)
		}
	})
}

// encoding/json refuses this as well.
func TestEmbeddedPointerToUnexportedStruct(t *testing.T) {
	t.Parallel()
	type hidden struct {
		A int `json:"a"`
	}
	type body struct{ *hidden }
	equal(t, decodeBody[body](t, `{}`), body{})
	rejectBody[body](t, `{"a":1}`).is(t, 500, "INTERNAL_SERVER_ERROR")
	equal(t, encoded(t, body{&hidden{1}}), `{"a":1}`)
}
