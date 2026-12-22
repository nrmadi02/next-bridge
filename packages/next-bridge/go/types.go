package bridge

import (
	"cmp"
	"encoding"
	"encoding/json"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"
)

var (
	timeType            = reflect.TypeFor[time.Time]()
	numberType          = reflect.TypeFor[json.Number]()
	jsonMarshalerType   = reflect.TypeFor[json.Marshaler]()
	jsonUnmarshalerType = reflect.TypeFor[json.Unmarshaler]()
	textMarshalerType   = reflect.TypeFor[encoding.TextMarshaler]()
	textUnmarshalerType = reflect.TypeFor[encoding.TextUnmarshaler]()
)

// typeInfo is what binding and encoding need to know about a type. It does not contain the info of
// other types, so building it for a recursive type ends.
type typeInfo struct {
	jsonMarshaler, jsonUnmarshaler bool
	textMarshaler, textUnmarshaler bool
	// bytes is true for a slice that is sent as a base64 string.
	bytes bool
	// fields and byName are only set for structs. The fields are in declaration order.
	fields []field
	byName map[string]int
}

// field is one JSON property of a struct. Fields of embedded structs are already merged.
type field struct {
	name      string
	key       string // the encoded name with a colon: `"name":`
	index     []int
	tagged    bool
	omitEmpty bool
	omitZero  bool
	quoted    bool // `json:",string"`
	required  bool // in a request
}

var typeInfos sync.Map // reflect.Type -> *typeInfo

func infoOf(t reflect.Type) *typeInfo {
	if info, ok := typeInfos.Load(t); ok {
		return info.(*typeInfo)
	}
	info, _ := typeInfos.LoadOrStore(t, newTypeInfo(t))
	return info.(*typeInfo)
}

func newTypeInfo(t reflect.Type) *typeInfo {
	// The method set of *T includes that of T. Pointers and interfaces are followed to the value
	// they hold, which is where the methods are looked up.
	info := &typeInfo{}
	if t.Kind() != reflect.Pointer && t.Kind() != reflect.Interface {
		p := reflect.PointerTo(t)
		info.jsonMarshaler = p.Implements(jsonMarshalerType)
		info.jsonUnmarshaler = p.Implements(jsonUnmarshalerType)
		info.textMarshaler = p.Implements(textMarshalerType)
		info.textUnmarshaler = p.Implements(textUnmarshalerType)
	}
	switch t.Kind() {
	case reflect.Slice:
		if t.Elem().Kind() == reflect.Uint8 {
			e := infoOf(t.Elem())
			info.bytes = !e.jsonMarshaler && !e.jsonUnmarshaler && !e.textMarshaler && !e.textUnmarshaler
		}
	case reflect.Struct:
		info.fields = structFields(t)
		info.byName = make(map[string]int, len(info.fields))
		for i, f := range info.fields {
			info.byName[f.name] = i
		}
	}
	return info
}

// structFields finds the JSON properties of a struct with the rules of encoding/json: a field
// hides the fields of the same name in more deeply embedded structs, at the same depth a tagged
// field wins, and otherwise fields of the same name hide each other.
func structFields(root reflect.Type) []field {
	type embedded struct {
		typ     reflect.Type
		index   []int
		pointer bool // reached through an embedded pointer, which may be nil
	}
	var found []field
	visited := map[reflect.Type]bool{}
	for level := []embedded{{typ: root}}; len(level) > 0; {
		var next []embedded
		for _, s := range level {
			// A type may occur more than once at the same level, but not again below it.
			visited[s.typ] = true
		}
		for _, s := range level {
			for i := range s.typ.NumField() {
				sf := s.typ.Field(i)
				t := sf.Type
				if t.Kind() == reflect.Pointer && t.Name() == "" {
					t = t.Elem()
				}
				if !sf.IsExported() && (!sf.Anonymous || t.Kind() != reflect.Struct) {
					continue
				}
				tag := sf.Tag.Get("json")
				if tag == "-" {
					continue
				}
				name, options, _ := strings.Cut(tag, ",")
				if !validName(name) {
					name = ""
				}
				index := append(slices.Clone(s.index), i)
				if name == "" && sf.Anonymous && t.Kind() == reflect.Struct {
					if !visited[t] {
						next = append(next, embedded{t, index, s.pointer || sf.Type.Kind() == reflect.Pointer})
					}
					continue
				}
				f := field{
					name:      cmp.Or(name, sf.Name),
					index:     index,
					tagged:    name != "",
					omitEmpty: hasOption(options, "omitempty"),
					omitZero:  hasOption(options, "omitzero"),
					quoted:    hasOption(options, "string") && isScalar(t.Kind()),
				}
				f.key = string(must(json.Marshal(f.name))) + ":"
				f.required = !s.pointer && !f.omitEmpty && !f.omitZero && sf.Type.Kind() != reflect.Pointer
				found = append(found, f)
			}
		}
		level = next
	}

	byName := map[string][]field{}
	for _, f := range found {
		byName[f.name] = append(byName[f.name], f)
	}
	fields := found[:0]
	for _, same := range byName {
		slices.SortStableFunc(same, func(a, b field) int {
			if c := cmp.Compare(len(a.index), len(b.index)); c != 0 || a.tagged == b.tagged {
				return c
			}
			if a.tagged {
				return -1
			}
			return 1
		})
		if len(same) == 1 || len(same[0].index) != len(same[1].index) || same[0].tagged != same[1].tagged {
			fields = append(fields, same[0])
		}
	}
	slices.SortFunc(fields, func(a, b field) int { return slices.Compare(a.index, b.index) })
	return fields
}

func hasOption(options, name string) bool {
	return slices.Contains(strings.Split(options, ","), name)
}

// validName reports whether encoding/json accepts the name in a tag.
func validName(name string) bool {
	for _, c := range name {
		if !strings.ContainsRune("!#$%&()*+-./:;<=>?@[]^_{|}~ ", c) && !unicode.IsLetter(c) && !unicode.IsDigit(c) {
			return false
		}
	}
	return name != ""
}

func isScalar(k reflect.Kind) bool {
	return k == reflect.String || k == reflect.Bool || isInt(k) || isUint(k) || isFloat(k)
}

func isInt(k reflect.Kind) bool   { return k >= reflect.Int && k <= reflect.Int64 }
func isUint(k reflect.Kind) bool  { return k >= reflect.Uint && k <= reflect.Uint64 }
func isFloat(k reflect.Kind) bool { return k == reflect.Float32 || k == reflect.Float64 }

// fieldForWrite returns a field and allocates the embedded pointers on the way.
func fieldForWrite(v reflect.Value, index []int) reflect.Value {
	for i, x := range index {
		if i > 0 && v.Kind() == reflect.Pointer {
			if v.IsNil() {
				if !v.CanSet() {
					panic(fmt.Sprintf("bridge: the embedded pointer to the unexported struct %s cannot be set", v.Type().Elem()))
				}
				v.Set(reflect.New(v.Type().Elem()))
			}
			v = v.Elem()
		}
		v = v.Field(x)
	}
	return v
}

// fieldForRead returns a field, or false if an embedded pointer on the way is nil.
func fieldForRead(v reflect.Value, index []int) (reflect.Value, bool) {
	for i, x := range index {
		if i > 0 && v.Kind() == reflect.Pointer {
			if v.IsNil() {
				return v, false
			}
			v = v.Elem()
		}
		v = v.Field(x)
	}
	return v, true
}

func must[T any](v T, err error) T {
	if err != nil {
		panic(err)
	}
	return v
}

// unsupported is for types that codegen rejects, so it only happens if codegen did not run.
func unsupported(t reflect.Type) {
	panic(fmt.Sprintf("bridge: the type %s is not supported here", t))
}
