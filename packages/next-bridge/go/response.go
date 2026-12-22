package bridge

import (
	"encoding"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"reflect"
	"slices"
	"strconv"
	"strings"
)

// ResponseMeta sets the status and headers of a successful response. It is not safe for concurrent
// use, and must not be used after the handler has returned.
type ResponseMeta struct {
	status int
	header http.Header
}

// Status sets the status, which must be between 200 and 299. The default is 200. It has no effect if
// the handler returns [Empty], which is always sent as 204. To send an error, return an error from
// the handler.
func (m *ResponseMeta) Status(code int) {
	if code < 200 || code > 299 {
		panic(fmt.Sprintf("bridge: the status must be between 200 and 299, not %d; return an error instead", code))
	}
	m.status = code
}

// Header returns the headers to send. Content-Type and Content-Length are always overwritten. In a
// [Stream], so are Cache-Control and X-Accel-Buffering, and in a [File], so is Content-Disposition.
func (m *ResponseMeta) Header() http.Header { return m.header }

// SetCookie adds a Set-Cookie header. An empty Path means "/". Without a path, browsers would only
// send the cookie to URLs in the same folder as the API route.
func (m *ResponseMeta) SetCookie(cookie *http.Cookie) {
	c := *cookie
	if c.Path == "" {
		c.Path = "/"
	}
	value := c.String()
	if value == "" {
		panic(fmt.Sprintf("bridge: the cookie name %q is not valid", cookie.Name))
	}
	m.header.Add("Set-Cookie", value)
}

// reply is a complete response.
type reply struct {
	status int
	header http.Header
	body   []byte // nil if there is none
}

func newReply[Res any](res *Res, meta *ResponseMeta) (*reply, error) {
	if _, ok := any(*res).(Empty); ok {
		return &reply{status: http.StatusNoContent, header: meta.header}, nil
	}
	result := &reply{status: meta.status, header: meta.header}
	if result.status == 0 {
		result.status = http.StatusOK
	}
	if result.status == http.StatusNoContent || result.status == http.StatusResetContent {
		return nil, fmt.Errorf("a response with status %d has no body; return bridge.Empty", result.status)
	}
	data, err := encodeJSON(reflect.ValueOf(res).Elem())
	result.body = data
	return result, err
}

func (p *reply) write(w http.ResponseWriter) {
	header := w.Header()
	mergeHeader(header, p.header)
	if p.body != nil {
		header.Set("Content-Type", "application/json")
		header.Set("Content-Length", strconv.Itoa(len(p.body)))
	}
	w.WriteHeader(p.status)
	_, _ = w.Write(p.body) // fails only if the client is gone
}

// mergeHeader overwrites the headers in dst, but keeps its cookies. The headers that describe the
// body are left to the caller.
func mergeHeader(dst, src http.Header) {
	for name, values := range src {
		if name == "Set-Cookie" {
			values = append(dst[name], values...)
		}
		dst[name] = values
	}
	dst.Del("Content-Type")
	dst.Del("Content-Length")
}

// maxDepth is also the limit of encoding/json for decoding.
const maxDepth = 10000

// encoder writes the same JSON as encoding/json, except that nil slices and maps are written as []
// and {}, a nil []byte as "", and JSON methods with a pointer receiver are always used. It only
// reads the value, because handlers may return data that is shared between requests.
type encoder struct {
	out   []byte
	depth int
}

func encodeJSON(v reflect.Value) ([]byte, error) {
	var e encoder
	if err := e.value(v, false); err != nil {
		return nil, fmt.Errorf("encoding the response: %w", err)
	}
	return e.out, nil
}

func (e *encoder) value(v reflect.Value, quoted bool) error {
	if !v.IsValid() {
		e.raw("null")
		return nil
	}
	if e.depth++; e.depth > maxDepth {
		return errors.New("the value is nested too deeply or contains itself")
	}
	defer func() { e.depth-- }()

	t := v.Type()
	if v.Kind() == reflect.Pointer || v.Kind() == reflect.Interface {
		if v.IsNil() {
			e.raw("null")
			return nil
		}
		return e.value(v.Elem(), quoted && v.Kind() == reflect.Pointer)
	}
	info := infoOf(t)
	switch {
	case info.jsonMarshaler:
		return e.standard(addressable(v).Addr().Interface())
	case info.textMarshaler:
		text, err := addressable(v).Addr().Interface().(encoding.TextMarshaler).MarshalText()
		if err != nil {
			return err
		}
		return e.standard(string(text))
	case t == numberType:
		return e.standard(v.Interface())
	case info.bytes:
		e.raw(`"`)
		e.out = base64.StdEncoding.AppendEncode(e.out, v.Bytes())
		e.raw(`"`)
		return nil
	}

	switch k := v.Kind(); {
	case k == reflect.Struct:
		return e.object(v, info)
	case k == reflect.Map:
		return e.dict(v)
	case k == reflect.Slice || k == reflect.Array:
		e.raw("[")
		for i := range v.Len() {
			if i > 0 {
				e.raw(",")
			}
			if err := e.value(v.Index(i), false); err != nil {
				return err
			}
		}
		e.raw("]")
		return nil
	case k == reflect.String:
		if quoted {
			return e.standard(string(must(json.Marshal(v.String()))))
		}
		return e.standard(v.String())
	case !isScalar(k):
		return fmt.Errorf("the type %s has no JSON representation", t)
	}

	if quoted {
		e.raw(`"`)
		defer e.raw(`"`)
	}
	switch k := v.Kind(); {
	case k == reflect.Bool:
		e.out = strconv.AppendBool(e.out, v.Bool())
	case isInt(k):
		e.out = strconv.AppendInt(e.out, v.Int(), 10)
	case isUint(k):
		e.out = strconv.AppendUint(e.out, v.Uint(), 10)
	case k == reflect.Float32:
		return e.standard(float32(v.Float()))
	default:
		return e.standard(v.Float())
	}
	return nil
}

func (e *encoder) raw(s string) { e.out = append(e.out, s...) }

// standard leaves a value to encoding/json.
func (e *encoder) standard(v any) error {
	data, err := json.Marshal(v)
	e.out = append(e.out, data...)
	return err
}

func (e *encoder) object(v reflect.Value, info *typeInfo) error {
	separator := "{"
	for i := range info.fields {
		f := &info.fields[i]
		value, ok := fieldForRead(v, f.index)
		if !ok || f.omitEmpty && isEmpty(value) || f.omitZero && isZero(value) {
			continue
		}
		e.raw(separator)
		e.raw(f.key)
		separator = ","
		if err := e.value(value, f.quoted); err != nil {
			return err
		}
	}
	if separator == "{" {
		e.raw("{")
	}
	e.raw("}")
	return nil
}

func (e *encoder) dict(v reflect.Value) error {
	type entry struct {
		name  string
		value reflect.Value
	}
	entries := make([]entry, 0, v.Len())
	for iter := v.MapRange(); iter.Next(); {
		name, err := keyName(iter.Key())
		if err != nil {
			return err
		}
		entries = append(entries, entry{name, iter.Value()})
	}
	slices.SortFunc(entries, func(a, b entry) int { return strings.Compare(a.name, b.name) })
	e.raw("{")
	for i, item := range entries {
		if i > 0 {
			e.raw(",")
		}
		if err := e.standard(item.name); err != nil {
			return err
		}
		e.raw(":")
		if err := e.value(item.value, false); err != nil {
			return err
		}
	}
	e.raw("}")
	return nil
}

func keyName(k reflect.Value) (string, error) {
	if k.Kind() == reflect.String {
		return k.String(), nil
	}
	if m, ok := k.Interface().(encoding.TextMarshaler); ok {
		if k.Kind() == reflect.Pointer && k.IsNil() {
			return "", nil
		}
		text, err := m.MarshalText()
		return string(text), err
	}
	switch {
	case isInt(k.Kind()):
		return strconv.FormatInt(k.Int(), 10), nil
	case isUint(k.Kind()):
		return strconv.FormatUint(k.Uint(), 10), nil
	}
	return "", fmt.Errorf("a map key of type %s has no JSON representation", k.Type())
}

// isEmpty is the rule of `omitempty`. Structs, including time.Time, are never empty.
func isEmpty(v reflect.Value) bool {
	switch v.Kind() {
	case reflect.Array, reflect.Map, reflect.Slice, reflect.String:
		return v.Len() == 0
	case reflect.Struct:
		return false
	}
	return v.IsZero()
}

type zeroer interface{ IsZero() bool }

var zeroerType = reflect.TypeFor[zeroer]()

// isZero is the rule of `omitzero`: the method IsZero if there is one, otherwise the zero value.
func isZero(v reflect.Value) bool {
	t := v.Type()
	if v.Kind() == reflect.Pointer || v.Kind() == reflect.Interface {
		if v.IsNil() || !t.Implements(zeroerType) {
			return v.IsNil()
		}
		// Not a call on a nil pointer inside of an interface, which could panic.
		return v.Elem().Kind() == reflect.Pointer && v.Elem().IsNil() || v.Interface().(zeroer).IsZero()
	}
	if reflect.PointerTo(t).Implements(zeroerType) {
		return addressable(v).Addr().Interface().(zeroer).IsZero()
	}
	return v.IsZero()
}

// addressable returns v, or a copy of it that has an address.
func addressable(v reflect.Value) reflect.Value {
	if v.CanAddr() {
		return v
	}
	c := reflect.New(v.Type()).Elem()
	c.Set(v)
	return c
}
