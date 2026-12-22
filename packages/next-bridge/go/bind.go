package bridge

import (
	"cmp"
	"encoding"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"reflect"
	"strconv"
	"strings"
	"sync"
)

// requestPlan says where each field of a request struct comes from.
type requestPlan struct {
	inputs []input
	form   map[string]bool // the names of the form fields
	body   *input
}

type input struct {
	source   string // "path", "query", or "form"; empty for the body
	name     string
	index    []int
	typ      reflect.Type // without its outer pointer
	optional bool
}

var requestPlans sync.Map // reflect.Type -> *requestPlan

func requestPlanOf(t reflect.Type) *requestPlan {
	if plan, ok := requestPlans.Load(t); ok {
		return plan.(*requestPlan)
	}
	if t.Kind() != reflect.Struct {
		panic(fmt.Sprintf("bridge: the request type must be a struct, not %s", t))
	}
	plan := &requestPlan{form: map[string]bool{}}
	plan.add(t, nil, false, map[reflect.Type]bool{})
	if plan.body != nil && len(plan.form) > 0 {
		panic(fmt.Sprintf("bridge: %s cannot have a field Body and fields with a `form` tag", t))
	}
	// So that issues are always reported in the order path, query, form, body.
	var ordered []input
	for _, source := range []string{"path", "query", "form"} {
		for _, in := range plan.inputs {
			if in.source == source {
				ordered = append(ordered, in)
			}
		}
	}
	plan.inputs = ordered
	stored, _ := requestPlans.LoadOrStore(t, plan)
	return stored.(*requestPlan)
}

func (p *requestPlan) add(t reflect.Type, parent []int, optional bool, seen map[reflect.Type]bool) {
	if seen[t] {
		return
	}
	seen[t] = true
	for i := range t.NumField() {
		sf := t.Field(i)
		in := input{
			index:    append(append([]int{}, parent...), i),
			typ:      deref(sf.Type),
			optional: optional || sf.Type.Kind() == reflect.Pointer,
		}
		source, tag := inputTag(sf)
		switch {
		case source != "":
			name, options, _ := strings.Cut(tag, ",")
			in.source, in.name = source, name
			if in.typ == uploadType {
				in.optional = optional // an upload is a pointer even if it is required
			}
			if source == "form" {
				p.form[name] = true
			}
			in.optional = in.optional || hasOption(options, "omitempty") || hasOption(options, "omitzero")
			p.inputs = append(p.inputs, in)
		case isEmbeddedStruct(sf):
			p.add(deref(sf.Type), in.index, in.optional, seen)
		case sf.Name == "Body":
			p.body = &in
		}
	}
}

func inputTag(sf reflect.StructField) (source, tag string) {
	for _, source := range []string{"path", "query", "form"} {
		if tag, ok := sf.Tag.Lookup(source); ok {
			return source, tag
		}
	}
	return "", ""
}

func isEmbeddedStruct(sf reflect.StructField) bool {
	return sf.Anonymous && deref(sf.Type).Kind() == reflect.Struct
}

func deref(t reflect.Type) reflect.Type {
	if t.Kind() == reflect.Pointer {
		return t.Elem()
	}
	return t
}

// bind fills the request struct v. It reports all missing and mistyped fields at once.
func bind(v reflect.Value, r *http.Request, cfg *config, files *uploads) error {
	plan := requestPlanOf(v.Type())
	var body []byte
	if plan.body != nil {
		var err error
		if body, err = readJSON(r, cmp.Or(cfg.maxBodySize, defaultJSONSize)); err != nil {
			return err
		}
	}

	var form map[string][]formValue
	if len(plan.form) > 0 {
		var err error
		if form, err = readForm(r, cmp.Or(cfg.maxBodySize, defaultFormSize), plan.form, files); err != nil {
			return err
		}
	}

	var issues issueList
	var query map[string][]string
	for _, in := range plan.inputs {
		switch in.source {
		case "path":
			bindPath(v, r, in, &issues)
		case "query":
			if query == nil {
				query = parseQuery(r.URL.RawQuery)
			}
			bindValues(v, query[in.name], setText, in, &issues)
		case "form":
			bindValues(v, form[in.name], setFormValue, in, &issues)
		}
	}
	if plan.body != nil {
		bindBody(v, body, plan.body, &issues)
	}
	return issues.err()
}

func bindPath(v reflect.Value, r *http.Request, in input, issues *issueList) {
	if isList(in.typ) {
		setList(fieldForWrite(v, in.index), catchAll(r, in.name), setText, in.name, issues)
		return
	}
	// Next never matches an empty segment, so an empty value means that the folder has no such
	// parameter.
	var values []string
	if value := r.PathValue(in.name); value != "" {
		values = []string{value}
	}
	bindFirst(v, values, setText, in, issues)
}

// setter stores a value in a field or in an element of a list. It returns what is wrong with the
// value, or "".
type setter[T any] func(reflect.Value, T) string

// bindValues binds the values of one key in the query or form.
func bindValues[T any](v reflect.Value, values []T, set setter[T], in input, issues *issueList) {
	if !isList(in.typ) {
		bindFirst(v, values, set, in, issues)
		return
	}
	// An empty array sends no key at all, so a missing required array is empty.
	if len(values) > 0 || !in.optional {
		setList(fieldForWrite(v, in.index), values, set, in.name, issues)
	}
}

// bindFirst uses the first value of a repeated key, like URLSearchParams.get.
func bindFirst[T any](v reflect.Value, values []T, set setter[T], in input, issues *issueList) {
	if len(values) == 0 {
		if !in.optional {
			issues.add(in.name, "is required")
		}
		return
	}
	if problem := set(fieldForWrite(v, in.index), values[0]); problem != "" {
		issues.add(in.name, problem)
	}
}

func isList(t reflect.Type) bool {
	return t.Kind() == reflect.Slice && !infoOf(t).textUnmarshaler && !infoOf(t).bytes
}

func setList[T any](v reflect.Value, values []T, set setter[T], name string, issues *issueList) {
	if v.Kind() == reflect.Pointer {
		v.Set(reflect.New(v.Type().Elem()))
		v = v.Elem()
	}
	v.Set(reflect.MakeSlice(v.Type(), len(values), len(values)))
	for i, value := range values {
		if problem := set(v.Index(i), value); problem != "" {
			issues.add(name+"."+strconv.Itoa(i), problem)
		}
	}
}

// setText sets v from a path, query, or form value. It returns what is wrong with the value, or "".
func setText(v reflect.Value, text string) string {
	if v.Kind() == reflect.Pointer {
		v.Set(reflect.New(v.Type().Elem()))
		return setText(v.Elem(), text)
	}
	if infoOf(v.Type()).textUnmarshaler {
		if err := v.Addr().Interface().(encoding.TextUnmarshaler).UnmarshalText([]byte(text)); err != nil {
			return shortMessage(err)
		}
		return ""
	}
	if v.Kind() == reflect.String {
		v.SetString(text)
		return ""
	}
	return setLiteral(v, text)
}

// setLiteral sets a boolean or number from its JSON notation, for JSON as well as for text. So
// "+1", "0x1", "1_000", "NaN", and "T" are never accepted. An integer may be written as "1.0" or
// "1e3", because JavaScript cannot tell the difference.
func setLiteral(v reflect.Value, text string) string {
	kind := v.Kind()
	switch {
	case kind == reflect.Bool:
		if text != "true" && text != "false" {
			return "expected true or false"
		}
		v.SetBool(text == "true")
		return ""
	case isInt(kind):
		if !isNumber(text) {
			return "expected an integer"
		}
		n, err := strconv.ParseInt(text, 10, 64)
		if errors.Is(err, strconv.ErrSyntax) {
			var f float64
			if f, err = integralFloat(text); errors.Is(err, strconv.ErrSyntax) {
				return "expected an integer"
			}
			n = int64(f)
		}
		if err != nil || v.OverflowInt(n) {
			return "is out of range for " + kind.String()
		}
		v.SetInt(n)
		return ""
	case isUint(kind):
		if !isNumber(text) {
			return "expected an integer"
		}
		n, err := strconv.ParseUint(text, 10, 64)
		if errors.Is(err, strconv.ErrSyntax) {
			var f float64
			if f, err = integralFloat(text); errors.Is(err, strconv.ErrSyntax) {
				return "expected an integer"
			}
			if f < 0 {
				err = strconv.ErrRange
			}
			n = uint64(max(f, 0))
		}
		if err != nil || v.OverflowUint(n) {
			return "is out of range for " + kind.String()
		}
		v.SetUint(n)
		return ""
	case isFloat(kind):
		if !isNumber(text) {
			return "expected a number"
		}
		f, err := strconv.ParseFloat(text, v.Type().Bits())
		if err != nil {
			return "is out of range for " + kind.String()
		}
		v.SetFloat(f)
		return ""
	}
	unsupported(v.Type())
	return ""
}

// isNumber reports whether text is a JSON number.
func isNumber(text string) bool {
	if text == "" {
		return false
	}
	first, last := text[0], text[len(text)-1]
	return (first == '-' || isDigit(first)) && isDigit(last) && json.Valid([]byte(text))
}

func isDigit(c byte) bool { return '0' <= c && c <= '9' }

// integralFloat parses an integer in a notation that strconv.ParseInt does not accept. The error
// is ErrSyntax if it is not an integer and ErrRange if a float64 cannot represent it exactly.
func integralFloat(text string) (float64, error) {
	f, err := strconv.ParseFloat(text, 64)
	if err == nil && f != math.Trunc(f) {
		return 0, strconv.ErrSyntax
	}
	if err != nil || math.Abs(f) > 1<<53 {
		return 0, strconv.ErrRange
	}
	return f, nil
}

// catchAll returns the decoded segments of a catch-all parameter.
//
// Next only gives the segments joined with "/", which loses the difference between "a%2Fb" and
// "a/b". A catch-all is always at the end of the URL, so the segments are the end of the URL path
// that has the same joined value. Joining one more segment always gives a longer value, so there is
// at most one such end, even if folder names repeat.
func catchAll(r *http.Request, name string) []string {
	joined := r.PathValue(name)
	if joined == "" {
		return nil
	}
	path := strings.TrimSuffix(strings.TrimPrefix(r.URL.EscapedPath(), "/"), "/")
	segments := strings.Split(path, "/")
	length := -1
	for i := len(segments) - 1; i >= 0 && length < len(joined); i-- {
		segment, err := url.PathUnescape(segments[i])
		if err != nil {
			break
		}
		// Next removes this internal prefix from parameters too.
		segments[i] = strings.TrimPrefix(segment, "_NEXTSEP_")
		length += len(segments[i]) + 1
		if length == len(joined) && strings.Join(segments[i:], "/") == joined {
			return segments[i:]
		}
	}
	// The URL does not end with the parameter. That does not happen in Next 16.5.
	return strings.Split(joined, "/")
}

// parseQuery parses a query string like URLSearchParams, so that a value means the same in Go and
// TypeScript. Unlike url.ParseQuery, it keeps pairs with ";" or an invalid escape.
func parseQuery(raw string) map[string][]string {
	values := map[string][]string{}
	for pair := range strings.SplitSeq(raw, "&") {
		if pair == "" {
			continue
		}
		key, value, _ := strings.Cut(pair, "=")
		key = unescapeQuery(key)
		values[key] = append(values[key], unescapeQuery(value))
	}
	return values
}

func unescapeQuery(s string) string {
	if !strings.ContainsAny(s, "%+") {
		return strings.ToValidUTF8(s, "\uFFFD")
	}
	out := make([]byte, 0, len(s))
	for i := 0; i < len(s); i++ {
		switch {
		case s[i] == '+':
			out = append(out, ' ')
			continue
		case s[i] == '%' && i+2 < len(s):
			if b, err := strconv.ParseUint(s[i+1:i+3], 16, 8); err == nil {
				out = append(out, byte(b))
				i += 2
				continue
			}
		}
		out = append(out, s[i])
	}
	return strings.ToValidUTF8(string(out), "\uFFFD")
}

// shortMessage cuts a message that may quote the input, so that a large request does not get an even
// larger response.
func shortMessage(err error) string {
	const limit = 200
	text := err.Error()
	if len(text) <= limit {
		return text
	}
	return strings.ToValidUTF8(text[:limit], "") + "..." // the cut can split a character
}
