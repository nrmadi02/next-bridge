package bridge

import (
	"bytes"
	"encoding"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"reflect"
	"strconv"
	"strings"
	"unicode/utf8"
)

// readJSON reads the body and checks its size, content type, and syntax, in that order. It returns
// nil if there is no body. Then the content type does not matter either.
func readJSON(r *http.Request, limit int64) ([]byte, error) {
	data, err := readBody(r, limit)
	if err != nil || len(data) == 0 {
		return nil, err
	}
	if err := checkContentType(r, "application/json"); err != nil {
		return nil, err
	}
	// This also rejects a byte order mark.
	var raw json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return nil, BadRequest("The body is not valid JSON: " + err.Error())
	}
	return data, nil
}

func readBody(r *http.Request, limit int64) ([]byte, error) {
	body, err := limitBody(r, limit)
	if body == nil || err != nil {
		return nil, err
	}
	data, err := io.ReadAll(body)
	if isTooLarge(err) {
		return nil, tooLarge(limit)
	}
	if err != nil {
		return nil, BadRequest("The body could not be read")
	}
	return data, nil
}

// limitBody returns nil if there is no body. Reading more than the limit gives an error for which
// isTooLarge is true.
func limitBody(r *http.Request, limit int64) (io.Reader, error) {
	if r.Body == nil {
		return nil, nil
	}
	if r.ContentLength > limit {
		return nil, tooLarge(limit)
	}
	// Without a ResponseWriter, it does not close the connection. See discardBody.
	return http.MaxBytesReader(nil, r.Body, limit), nil
}

func isTooLarge(err error) bool { return errors.As(err, new(*http.MaxBytesError)) }

func tooLarge(limit int64) error {
	return newError("PAYLOAD_TOO_LARGE", http.StatusRequestEntityTooLarge,
		fmt.Sprintf("The body is larger than %d bytes", limit))
}

// maxDiscard limits how much of an unwanted body is read. It only costs time, not memory.
const maxDiscard = 64 << 20

// discardBody reads what is left of the body. The proxy of Next drops the header "Connection: close"
// and keeps the connection to the client open, so the next request on it would wait forever behind
// the unread rest.
func discardBody(r *http.Request) {
	if r.Body != nil {
		_, _ = io.CopyN(io.Discard, r.Body, maxDiscard) // an error means that there is nothing left
	}
}

func bindBody(v reflect.Value, data []byte, in *input, issues *issueList) {
	if data == nil {
		if !in.optional {
			issues.add("body", "is required")
		}
		return
	}
	d := decoder{data: data, path: []segment{{name: "body"}}}
	issues.list = append(issues.list, d.value(fieldForWrite(v, in.index), false)...)
}

// decoder decodes JSON that is already known to be valid.
//
// encoding/json is not enough here. It ignores missing fields, accepts null everywhere, matches
// property names without regard to case, and stops at the first mistyped value. The names of
// issues also need array indexes.
//
// A property that occurs twice has its last value, and property names are case-sensitive. Both are
// what JSON.parse does.
type decoder struct {
	data  []byte
	pos   int
	path  []segment
	count int // issues so far, without those of overwritten properties
}

// segment is a part of a path: a name, or an index if isIndex is set.
type segment struct {
	name    string
	index   int
	isIndex bool
}

func (d *decoder) issue(message string) []issue {
	if d.count >= maxIssues {
		return nil
	}
	d.count++
	parts := make([]string, len(d.path))
	for i, s := range d.path {
		parts[i] = s.name
		if s.isIndex {
			parts[i] = strconv.Itoa(s.index)
		}
	}
	return []issue{{Path: strings.Join(parts, "."), Message: message}}
}

func (d *decoder) at(s segment, v reflect.Value, quoted bool) []issue {
	d.path = append(d.path, s)
	issues := d.value(v, quoted)
	d.path = d.path[:len(d.path)-1]
	return issues
}

// value decodes the next JSON value into v and moves behind it.
func (d *decoder) value(v reflect.Value, quoted bool) []issue {
	d.space()
	t := v.Type()
	null := d.data[d.pos] == 'n'
	if v.Kind() == reflect.Pointer {
		if null {
			d.skip()
			v.SetZero()
			return nil
		}
		v.Set(reflect.New(t.Elem()))
		return d.value(v.Elem(), quoted)
	}
	if v.Kind() == reflect.Interface {
		if v.NumMethod() != 0 {
			unsupported(t)
		}
		return d.standard(v)
	}
	info := infoOf(t)
	if null && (t == timeType || !info.jsonUnmarshaler) {
		d.skip()
		return d.issue("must not be null")
	}
	switch {
	case info.jsonUnmarshaler || t == numberType:
		return d.standard(v)
	case info.textUnmarshaler:
		text, ok := d.text()
		if !ok {
			return d.mismatch("a string")
		}
		if err := v.Addr().Interface().(encoding.TextUnmarshaler).UnmarshalText([]byte(text)); err != nil {
			return d.issue(shortMessage(err))
		}
		return nil
	case info.bytes:
		text, ok := d.text()
		if !ok {
			return d.mismatch("a base64 string")
		}
		data, err := base64.StdEncoding.DecodeString(text)
		if err != nil {
			return d.issue("expected a base64 string")
		}
		v.SetBytes(data)
		return nil
	}
	switch v.Kind() {
	case reflect.Struct:
		return d.object(v, info)
	case reflect.Map:
		return d.dict(v)
	case reflect.Slice, reflect.Array:
		return d.array(v)
	}
	return d.scalar(v, quoted)
}

// standard leaves a value to encoding/json, for types that decide about their JSON themselves.
func (d *decoder) standard(v reflect.Value) []issue {
	if err := json.Unmarshal(d.skip(), v.Addr().Interface()); err != nil {
		return d.issue(shortMessage(err))
	}
	return nil
}

func (d *decoder) scalar(v reflect.Value, quoted bool) []issue {
	if quoted || v.Kind() == reflect.String {
		text, ok := d.text()
		if !ok {
			return d.mismatch("a string")
		}
		if v.Kind() == reflect.String {
			if quoted {
				inner := []byte(text)
				if len(inner) == 0 || inner[0] != '"' || json.Unmarshal(inner, &text) != nil {
					return d.issue("expected a string that contains a JSON string")
				}
			}
			v.SetString(text)
			return nil
		}
		if problem := setLiteral(v, text); problem != "" {
			return d.issue(problem)
		}
		return nil
	}
	c, want := d.data[d.pos], "a number"
	ok := c == '-' || isDigit(c)
	if v.Kind() == reflect.Bool {
		want, ok = "a boolean", c == 't' || c == 'f'
	}
	if !isScalar(v.Kind()) {
		unsupported(v.Type())
	}
	if !ok {
		return d.mismatch(want)
	}
	if problem := setLiteral(v, string(d.skip())); problem != "" {
		return d.issue(problem)
	}
	return nil
}

func (d *decoder) object(v reflect.Value, info *typeInfo) []issue {
	if d.data[d.pos] != '{' {
		return d.mismatch("an object")
	}
	seen := make([]bool, len(info.fields))
	var issues map[int][]issue
	for d.next('}') {
		name := d.key()
		i, ok := info.byName[name]
		if !ok {
			d.space()
			d.skip()
			continue
		}
		f := &info.fields[i]
		target := fieldForWrite(v, f.index)
		if seen[i] {
			target.SetZero()
			d.count -= len(issues[i])
			delete(issues, i)
		}
		seen[i] = true
		if found := d.at(segment{name: name}, target, f.quoted); found != nil {
			if issues == nil {
				issues = map[int][]issue{}
			}
			issues[i] = found
		}
	}
	// Issues are in the order of the struct, like those of the `validate` tags.
	var all []issue
	for i := range info.fields {
		found := issues[i]
		if !seen[i] && info.fields[i].required {
			d.path = append(d.path, segment{name: info.fields[i].name})
			found = d.issue("is required")
			d.path = d.path[:len(d.path)-1]
		}
		all = join(all, found)
	}
	return all
}

func (d *decoder) dict(v reflect.Value) []issue {
	t := v.Type()
	if t.Key().Kind() != reflect.String {
		unsupported(t)
	}
	if d.data[d.pos] != '{' {
		return d.mismatch("an object")
	}
	v.Set(reflect.MakeMap(t))
	issues := map[string][]issue{}
	var order []string // names with issues
	for d.next('}') {
		name := d.key()
		value := reflect.New(t.Elem()).Elem()
		found := d.at(segment{name: name}, value, false)
		if old, ok := issues[name]; ok {
			d.count -= len(old)
			issues[name] = found
		} else if found != nil {
			issues[name] = found
			order = append(order, name)
		}
		v.SetMapIndex(reflect.ValueOf(name).Convert(t.Key()), value)
	}
	var all []issue
	for _, name := range order {
		all = join(all, issues[name])
	}
	return all
}

func (d *decoder) array(v reflect.Value) []issue {
	if d.data[d.pos] != '[' {
		return d.mismatch("an array")
	}
	fixed := v.Kind() == reflect.Array
	if !fixed {
		v.Set(reflect.MakeSlice(v.Type(), 0, 0))
	}
	var all []issue
	n := 0
	for ; d.next(']'); n++ {
		if fixed && n >= v.Len() {
			d.space()
			d.skip()
			continue
		}
		if !fixed {
			v.Grow(1)
			v.SetLen(n + 1)
		}
		all = join(all, d.at(segment{index: n, isIndex: true}, v.Index(n), false))
	}
	if fixed && n != v.Len() {
		return join(d.issue(fmt.Sprintf("expected %d items, got %d", v.Len(), n)), all)
	}
	return all
}

func join(a, b []issue) []issue {
	if len(a) == 0 {
		return b
	}
	return append(a, b...)
}

func (d *decoder) mismatch(want string) []issue {
	got := "a number"
	switch d.data[d.pos] {
	case '{':
		got = "an object"
	case '[':
		got = "an array"
	case '"':
		got = "a string"
	case 't', 'f':
		got = "a boolean"
	}
	d.skip()
	return d.issue("expected " + want + ", got " + got)
}

func (d *decoder) space() {
	for d.data[d.pos] <= ' ' {
		d.pos++
	}
}

// next moves to the next element of an object or array. It returns false behind the end.
func (d *decoder) next(end byte) bool {
	d.space()
	if d.data[d.pos] != end {
		d.pos++ // the opening bracket or a comma
		d.space()
	}
	if d.data[d.pos] == end {
		d.pos++
		return false
	}
	return true
}

// key reads a property name and the colon.
func (d *decoder) key() string {
	name, _ := d.text()
	d.space()
	d.pos++
	return name
}

// text reads a string. It returns false and does not move if the next value is not a string.
func (d *decoder) text() (string, bool) {
	if d.data[d.pos] != '"' {
		return "", false
	}
	raw := d.skip()
	if inner := raw[1 : len(raw)-1]; bytes.IndexByte(inner, '\\') < 0 && utf8.Valid(inner) {
		return string(inner), true
	}
	var text string
	must(0, json.Unmarshal(raw, &text))
	return text, true
}

// skip moves behind the next value and returns its JSON.
func (d *decoder) skip() []byte {
	start, depth := d.pos, 0
	for d.pos < len(d.data) {
		switch d.data[d.pos] {
		case '"':
			for d.pos++; d.data[d.pos] != '"'; d.pos++ {
				if d.data[d.pos] == '\\' {
					d.pos++
				}
			}
			d.pos++
		case '{', '[':
			depth++
			d.pos++
			continue
		case '}', ']':
			depth--
			d.pos++
		case ',', ':', ' ', '\t', '\r', '\n':
			d.pos++
			continue
		default: // a number, true, false, or null
			for d.pos < len(d.data) && !strings.ContainsRune(",:]} \t\r\n", rune(d.data[d.pos])) {
				d.pos++
			}
		}
		if depth == 0 {
			return d.data[start:d.pos]
		}
	}
	return d.data[start:d.pos]
}
