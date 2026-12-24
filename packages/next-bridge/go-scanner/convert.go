package main

import (
	"cmp"
	"fmt"
	"go/constant"
	"go/token"
	"go/types"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"unicode"
)

// site is where a diagnostic is reported, relative to the app root.
type site = SourceLocation

// converter turns the Go types of one route into IR. What it accepts has to match what the SDK can
// decode and encode; see types.go, body.go, and response.go there.
type converter struct {
	*loader
	route *routePackage
	self  *sourcePackage // the route package

	types       map[string]*TypeDef
	diagnostics []Diagnostic
	// inRequest is set while converting the request. Some warnings only make sense there. The request
	// is converted first, so types that are also used in the response do get those warnings.
	inRequest bool
	checked   map[string]bool // named types seen by checkRules
}

func (c *converter) report(at site, severity, code, message, hint string) {
	c.diagnostics = append(c.diagnostics, Diagnostic{severity, code, message, hint, at.File, at.Line})
}

func (c *converter) position(pos token.Pos) token.Position {
	return c.fset.PositionFor(pos, false)
}

func (c *converter) at(pos token.Pos) site {
	p := c.position(pos)
	return site{c.rel(p.Filename), p.Line}
}

// siteOf returns the position of obj, or fallback if obj is not declared in the project, because the
// user cannot change code in the standard library or a downloaded module.
func (c *converter) siteOf(obj types.Object, fallback site) site {
	if obj.Pkg() == nil {
		return fallback
	}
	if obj.Pkg().Path() != c.route.path {
		if meta := c.metas[obj.Pkg().Path()]; meta == nil || !isLocal(meta) {
			return fallback
		}
	}
	if !filepath.IsAbs(c.position(obj.Pos()).Filename) {
		return fallback
	}
	return c.at(obj.Pos())
}

// ref converts a type. Rules are the validate rules that apply to it.
func (c *converter) ref(t types.Type, rules []ValidateRule, at site) *TypeRef {
	t = types.Unalias(t)
	if pointer, ok := t.(*types.Pointer); ok {
		if isUpload(t) {
			return &TypeRef{Kind: "upload"} // the SDK never leaves an element nil
		}
		return &TypeRef{Kind: "nullable", Type: c.ref(pointer.Elem(), rules, at)}
	}
	if kind := ownKind(t); kind != "" {
		return &TypeRef{Kind: kind}
	}
	if isNumber(t) {
		return &TypeRef{Kind: "float", Format: "json.Number"} // a string in Go, but a number in JSON
	}
	if isEmpty(t) {
		return &TypeRef{Kind: "struct", Fields: []Field{}}
	}
	if named, ok := t.(*types.Named); ok {
		// A oneof rule belongs to the field, so the shared definition cannot be used.
		if leaf, leafRules := peel(named, rules); !isString(leaf) || oneofValues(leafRules) == nil {
			return c.named(named, at)
		}
	}

	switch u := t.Underlying().(type) {
	case *types.Basic:
		switch info := u.Info(); {
		case info&types.IsString != 0:
			if values := oneofValues(rules); values != nil {
				return &TypeRef{Kind: "enum", Values: values}
			}
			return &TypeRef{Kind: "string"}
		case info&types.IsBoolean != 0:
			return &TypeRef{Kind: "boolean"}
		case info&types.IsInteger != 0 && u.Kind() != types.Uintptr:
			return &TypeRef{Kind: "integer", Format: types.Typ[u.Kind()].Name()} // "uint8" for byte
		case info&types.IsFloat != 0:
			return &TypeRef{Kind: "float", Format: u.Name()}
		}
	case *types.Slice:
		return &TypeRef{Kind: "array", Items: c.ref(u.Elem(), elementRules(rules), at)}
	case *types.Array:
		length := u.Len()
		return &TypeRef{Kind: "array", Items: c.ref(u.Elem(), elementRules(rules), at), Length: &length}
	case *types.Map:
		if isString(u.Key()) {
			return &TypeRef{Kind: "map", Values: c.ref(u.Elem(), elementRules(rules), at)}
		}
		c.report(at, "error", "unsupported-type",
			fmt.Sprintf("Type %s has keys that are not strings.", c.display(t)), "Use a map with string keys.")
		return &TypeRef{Kind: "unknown"}
	case *types.Struct:
		return &TypeRef{Kind: "struct", Fields: c.structFields(u, at)}
	}
	hint := "Use a type that JSON can represent, or leave the field out with json:\"-\"."
	if types.IsInterface(t) {
		hint = "Use a concrete type, or any."
	}
	c.report(at, "error", "unsupported-type", fmt.Sprintf("Type %s cannot be converted to TypeScript.", c.display(t)), hint)
	return &TypeRef{Kind: "unknown"}
}

func (c *converter) named(named *types.Named, at site) *TypeRef {
	id := c.typeID(named)
	ref := &TypeRef{Kind: "ref", ID: id}
	if c.types[id] != nil {
		return ref
	}
	obj := named.Obj()
	def := &TypeDef{Name: obj.Name()}
	if obj.Pkg() != nil {
		def.Package = obj.Pkg().Path()
	}
	c.types[id] = def // before its fields, which may refer to it
	at = c.siteOf(obj, at)
	if values := c.constants(named); len(values) > 0 {
		def.Type = &TypeRef{Kind: "enum", Values: values}
	} else {
		def.Type = c.ref(named.Underlying(), nil, at)
	}
	for arg := range named.TypeArgs().Types() {
		def.TypeArgs = append(def.TypeArgs, c.ref(arg, nil, at))
	}
	return ref
}

// typeID returns the notation described at TypeId in ir.ts.
func (c *converter) typeID(t types.Type) string {
	switch t := types.Unalias(t).(type) {
	case *types.Named:
		id := t.Obj().Name()
		if pkg := t.Obj().Pkg(); pkg != nil {
			id = pkg.Path() + "." + id
		}
		var args []string
		for arg := range t.TypeArgs().Types() {
			args = append(args, c.typeID(arg))
		}
		if args != nil {
			id += "[" + strings.Join(args, ",") + "]"
		}
		return id
	case *types.Basic:
		return types.Typ[t.Kind()].Name()
	case *types.Pointer:
		return "*" + c.typeID(t.Elem())
	case *types.Slice:
		return "[]" + c.typeID(t.Elem())
	case *types.Array:
		return fmt.Sprintf("[%d]%s", t.Len(), c.typeID(t.Elem()))
	case *types.Map:
		return "map[" + c.typeID(t.Key()) + "]" + c.typeID(t.Elem())
	default:
		return types.TypeString(t, nil)
	}
}

// display returns a type as it is written in the route file.
func (c *converter) display(t types.Type) string {
	return types.TypeString(t, func(pkg *types.Package) string {
		if pkg.Path() == c.route.path {
			return ""
		}
		return pkg.Name()
	})
}

// constants returns the values of the constants declared with a named string type, in source order.
func (c *converter) constants(named *types.Named) []string {
	pkg := named.Obj().Pkg()
	if pkg == nil || !isString(named) {
		return nil
	}
	if pkg.Path() == c.route.path {
		pkg = c.self.types
	} else if meta := c.metas[pkg.Path()]; meta != nil && isLocal(meta) {
		pkg = c.source(pkg.Path()).types // export data has no unexported constants
	}
	id := c.typeID(named)
	var found []*types.Const
	for _, name := range pkg.Scope().Names() {
		if value, ok := pkg.Scope().Lookup(name).(*types.Const); ok && c.typeID(value.Type()) == id {
			found = append(found, value)
		}
	}
	slices.SortFunc(found, func(a, b *types.Const) int {
		x, y := c.position(a.Pos()), c.position(b.Pos())
		return cmp.Or(cmp.Compare(x.Filename, y.Filename), cmp.Compare(x.Line, y.Line), cmp.Compare(x.Column, y.Column))
	})
	var values []string
	for _, value := range found {
		if s := constant.StringVal(value.Val()); !slices.Contains(values, s) {
			values = append(values, s)
		}
	}
	return values
}

// jsonField is a struct field that encoding/json would use.
type jsonField struct {
	v       *types.Var
	tag     reflect.StructTag
	name    string
	options []string
	tagged  bool
	index   []int
	embedding
}

// embedding says what the embedded structs around a field mean for it.
type embedding struct {
	optional    bool // one of them is a pointer
	conditional bool // one of them is a pointer or has a validate tag, so the rules may not run
}

func (e embedding) in(v *types.Var, tag reflect.StructTag) embedding {
	pointer := isPointer(v.Type())
	return embedding{e.optional || pointer, e.conditional || pointer || tag.Get("validate") != ""}
}

func (c *converter) structFields(s *types.Struct, at site) []Field {
	fields := []Field{}
	for _, f := range c.jsonFields(s) {
		field := c.field(f.v, f.name, f.options, f.tag, true, c.siteOf(f.v, at))
		field.Request.Optional = field.Request.Optional || f.optional
		field.Response.Optional = field.Response.Optional || f.optional
		field.Conditional = f.conditional
		fields = append(fields, field)
	}
	return fields
}

// jsonFields follows the rules of encoding/json for embedded structs and duplicate names.
func (c *converter) jsonFields(root *types.Struct) []jsonField {
	type level struct {
		s     *types.Struct
		index []int
		embedding
	}
	var fields []jsonField
	seen := map[string]bool{}
	for current := []level{{s: root}}; len(current) > 0; {
		var next []level
		var ids []string
		for _, parent := range current {
			for i := range parent.s.NumFields() {
				v := parent.s.Field(i)
				t := types.Unalias(deref(v.Type()))
				embedded, isStruct := t.Underlying().(*types.Struct)
				if !v.Exported() && !(v.Embedded() && isStruct) {
					continue
				}
				tag := reflect.StructTag(parent.s.Tag(i))
				value := tag.Get("json")
				if value == "-" {
					continue
				}
				options := strings.Split(value, ",")
				name := options[0]
				if !isValidName(name) {
					name = ""
				}
				index := append(slices.Clone(parent.index), i)
				if name == "" && v.Embedded() && isStruct {
					// A type may occur more than once at the same level, but not again below it.
					if id := c.typeID(t); !seen[id] {
						next = append(next, level{embedded, index, parent.in(v, tag)})
						ids = append(ids, id)
					}
					continue
				}
				fields = append(fields, jsonField{v, tag, cmp.Or(name, v.Name()), options[1:], name != "", index, parent.embedding})
			}
		}
		for _, id := range ids {
			seen[id] = true
		}
		current = next
	}

	// The least nested field wins, then a tagged one. Otherwise all fields with that name are dropped.
	byName := map[string][]jsonField{}
	for _, f := range fields {
		same := byName[f.name]
		if len(same) == 0 || len(same[0].index) == len(f.index) {
			byName[f.name] = append(same, f)
		}
	}
	fields = slices.DeleteFunc(fields, func(f jsonField) bool {
		same := byName[f.name]
		if len(same) > 1 {
			same = slices.DeleteFunc(slices.Clone(same), func(f jsonField) bool { return !f.tagged })
		}
		return len(same) != 1 || !slices.Equal(same[0].index, f.index)
	})
	slices.SortFunc(fields, func(a, b jsonField) int { return slices.Compare(a.index, b.index) })
	return fields
}

// isValidName is isValidTag from encoding/json.
func isValidName(name string) bool {
	for _, r := range name {
		if !strings.ContainsRune("!#$%&()*+-./:;<=>?@[]^_{|}~ ", r) && !unicode.IsLetter(r) && !unicode.IsDigit(r) {
			return false
		}
	}
	return name != ""
}

// field converts a field of the request or of a JSON object. The options come from its json, path,
// query, or form tag.
func (c *converter) field(v *types.Var, name string, options []string, tag reflect.StructTag, isJSON bool, at site) Field {
	t := types.Unalias(deref(v.Type()))
	_, pointer := v.Type().Underlying().(*types.Pointer) // also for `type T *S`, whose zero value is nil too
	rules := parseRules(tag.Get("validate"))
	field := Field{Name: name, Type: c.ref(t, rules, at), Pointer: pointer, Validate: rules, Description: c.description(v)}

	omitempty, omitzero := slices.Contains(options, "omitempty"), slices.Contains(options, "omitzero")
	field.Request = Presence{Optional: pointer && !isUpload(v.Type()) || omitempty || omitzero, Nullable: pointer && isJSON}
	if isJSON {
		_, isBasic := t.Underlying().(*types.Basic)
		field.Quoted = isBasic && ownKind(t) == "" && !isNumber(t) && slices.Contains(options, "string")
		_, isStruct := t.Underlying().(*types.Struct)
		optional := omitzero || omitempty && (pointer || !isStruct)
		field.Response = &Presence{Optional: optional, Nullable: pointer && !optional}
	}

	c.warnPrecision("Field "+v.Name(), v.Type(), field.Quoted, isJSON, at)
	if c.inRequest {
		c.warnRules(v, field, at)
	}
	return field
}

// warnRules reports fields whose validate tag does not do what their type suggests.
func (c *converter) warnRules(v *types.Var, field Field, at site) {
	leaf, leafRules := peel(v.Type(), field.Validate)
	// The tag of a field with a type parameter would apply to every instance.
	origin, _ := peel(v.Origin().Type(), nil)
	_, isParam := origin.(*types.TypeParam)
	if named, ok := leaf.(*types.Named); ok && !isParam && ownKind(leaf) == "" && oneofValues(leafRules) == nil {
		if values := c.constants(named); len(values) > 0 {
			for i, value := range values {
				if value == "" || strings.ContainsFunc(value, unicode.IsSpace) {
					values[i] = "'" + value + "'"
				}
			}
			rule := "oneof=" + strings.NewReplacer(",", "0x2C", "|", "0x7C").Replace(strings.Join(values, " "))
			for t := types.Unalias(v.Type()); t != nil && t != leaf; {
				if isPointer(t) {
					t = types.Unalias(deref(t))
				} else {
					t = types.Unalias(elem(t))
					rule = "dive," + rule
				}
			}
			c.report(at, "warning", "enum-without-oneof",
				fmt.Sprintf("Field %s accepts any string at runtime, although its TypeScript type is a union.", v.Name()),
				fmt.Sprintf("Add validate:%q.", rule))
		}
	}
	own := ownRules(field.Validate)
	if ownKind(leaf) == "upload" {
		// These are meant to run when the file is missing.
		own = slices.DeleteFunc(slices.Clone(own), isRule(conditionalRules...))
	}
	if field.Request.Optional && len(own) > 0 && own[0].Rule != "-" && !slices.ContainsFunc(own, isRule(omitRules...)) {
		c.report(at, "warning", "validate-without-omitempty",
			fmt.Sprintf("Field %s is optional, but its validate rules also run when it is missing.", v.Name()),
			"Start the validate tag with omitempty.")
	}
}

// warnPrecision reports types whose TypeScript type says less than the Go type.
func (c *converter) warnPrecision(subject string, t types.Type, quoted, canQuote bool, at site) {
	leaf, _ := peel(t, nil)
	if ownKind(leaf) == "unknown" && !types.IsInterface(leaf) && !isRawMessage(leaf) {
		c.report(at, "warning", "custom-json-marshaler",
			fmt.Sprintf("Type %s has custom JSON methods, so its TypeScript type is unknown.", c.display(leaf)),
			"Implement encoding.TextMarshaler instead if the value is a string.")
		return
	}
	basic, ok := leaf.Underlying().(*types.Basic)
	if !ok || quoted || ownKind(leaf) != "" || basic.Kind() != types.Int64 && basic.Kind() != types.Uint64 {
		return
	}
	name := "an int64"
	if basic.Kind() == types.Uint64 {
		name = "a uint64"
	}
	hint := "Use a string to keep every digit."
	if canQuote && types.Unalias(deref(t)) == leaf {
		hint = `Add ",string" to the json tag to send it as a string.`
	}
	c.report(at, "warning", "int64-precision",
		fmt.Sprintf("%s is %s, which can lose precision as a TypeScript number.", subject, name), hint)
}

// checkDirection reports types that are only valid in the other direction, in t and everything below
// it. The IR does not say this, because it has one description of a type for both directions.
func (c *converter) checkDirection(t types.Type, at site, seen map[string]bool) {
	t = types.Unalias(t)
	if pointer, ok := t.(*types.Pointer); ok {
		c.checkDirection(pointer.Elem(), at, seen)
		return
	}
	if kind := ownKind(t); kind != "" {
		if kind == "upload" || kind == "file" {
			c.reportFile(kind, at)
			return
		}
		has, needs, signature := "UnmarshalText", "MarshalText", "func() ([]byte, error)"
		if c.inRequest {
			has, needs, signature = "MarshalText", "UnmarshalText", "func([]byte) error"
		}
		if kind == "text" && !hasMethod(t, needs, signature) {
			c.report(at, "error", "unsupported-type",
				fmt.Sprintf("Type %s has the method %s but not %s, so it is a string in only one direction.", c.display(t), has, needs),
				fmt.Sprintf("Add the method %s, or use another type here.", needs))
		}
		return
	}
	if isEmpty(t) {
		return
	}
	if named, ok := t.(*types.Named); ok {
		id := c.typeID(named)
		if seen[id] {
			return
		}
		seen[id] = true
	}
	if item := elem(t); item != nil {
		c.checkDirection(item, at, seen)
		return
	}
	fields, ok := t.Underlying().(*types.Struct)
	if !ok {
		return
	}
	for i := range fields.NumFields() {
		v := fields.Field(i)
		if reflect.StructTag(fields.Tag(i)).Get("json") == "-" || !v.Exported() && !v.Embedded() {
			continue
		}
		at := c.siteOf(v, at)
		c.checkEmbedded(v, at)
		c.checkDirection(v.Type(), at, seen)
	}
}

// reportFile reports an Upload or FileResult in the wrong place. The message has to be the same for
// every check that finds it, because equal diagnostics are merged.
func (c *converter) reportFile(kind string, at site) {
	if kind == "upload" {
		c.report(at, "error", "unsupported-type",
			"bridge.Upload can only be a form field of the type *bridge.Upload or []*bridge.Upload.",
			"Use one of these types with a tag such as form:\"file\" in the request struct. To send a file, use bridge.File.")
		return
	}
	c.report(at, "error", "unsupported-type",
		"bridge.FileResult can only be the result of a function that is passed to bridge.File.",
		"Return it from the function itself, as (bridge.FileResult, error), and pass that function to bridge.File.")
}

// checkEmbedded reports an embedded pointer that the SDK cannot set, because Go does not allow
// reflection to set unexported fields.
func (c *converter) checkEmbedded(v *types.Var, at site) {
	if _, isStruct := deref(v.Type()).Underlying().(*types.Struct); c.inRequest && isStruct && v.Embedded() && !v.Exported() && isPointer(v.Type()) {
		c.report(at, "error", "unsupported-type",
			fmt.Sprintf("The embedded pointer %s is not exported, so a request cannot fill it in.", v.Name()),
			"Embed it without a pointer, or export the type.")
	}
}

func isPointer(t types.Type) bool {
	_, ok := types.Unalias(t).(*types.Pointer)
	return ok
}

func deref(t types.Type) types.Type {
	if pointer, ok := types.Unalias(t).(*types.Pointer); ok {
		return pointer.Elem()
	}
	return t
}

// elem returns the element type of a slice, array, or map, or nil.
func elem(t types.Type) types.Type {
	switch u := t.Underlying().(type) {
	case *types.Slice:
		return u.Elem()
	case *types.Array:
		return u.Elem()
	case *types.Map:
		return u.Elem()
	}
	return nil
}

// peel removes pointers, slices, arrays, and maps, and returns the rules that apply to what is left.
func peel(t types.Type, rules []ValidateRule) (types.Type, []ValidateRule) {
	seen := map[types.Type]bool{} // type T []T
	for {
		t = types.Unalias(t)
		if isPointer(t) {
			t = types.Unalias(deref(t))
		}
		if seen[t] || ownKind(t) != "" {
			return t, rules
		}
		seen[t] = true
		if isPointer(t) {
			continue
		}
		next := elem(t)
		if next == nil {
			return t, rules
		}
		t, rules = next, elementRules(rules)
	}
}

// ownKind returns the kind of types that are described without looking inside, or "".
func ownKind(t types.Type) string {
	switch u := t.Underlying().(type) {
	case *types.Interface:
		if _, isParam := t.(*types.TypeParam); !isParam && u.Empty() {
			return "unknown"
		}
		return ""
	case *types.Pointer:
		return ""
	}
	switch {
	case isNamed(t, "time", "Time"):
		return "time"
	case isNamed(t, sdkPath, "Upload"):
		return "upload"
	case isNamed(t, sdkPath, "FileResult"):
		return "file"
	}
	if hasMethod(t, "MarshalJSON", "func() ([]byte, error)") || hasMethod(t, "UnmarshalJSON", "func([]byte) error") {
		return "unknown"
	}
	if hasMethod(t, "MarshalText", "func() ([]byte, error)") || hasMethod(t, "UnmarshalText", "func([]byte) error") {
		return "text"
	}
	if slice, ok := t.Underlying().(*types.Slice); ok {
		item := types.Unalias(slice.Elem())
		if basic, ok := item.Underlying().(*types.Basic); ok && basic.Kind() == types.Uint8 && ownKind(item) == "" {
			return "bytes"
		}
	}
	return ""
}

// hasMethod reports whether t or *t has the method.
func hasMethod(t types.Type, name, signature string) bool {
	obj, _, _ := types.LookupFieldOrMethod(t, true, nil, name)
	method, ok := obj.(*types.Func)
	return ok && signatureOf(method) == signature
}

// signatureOf returns a signature without parameter names, such as "func([]byte) error".
func signatureOf(method *types.Func) string {
	unnamed := func(tuple *types.Tuple) *types.Tuple {
		var vars []*types.Var
		for v := range tuple.Variables() {
			vars = append(vars, types.NewParam(token.NoPos, nil, "", types.Unalias(v.Type())))
		}
		return types.NewTuple(vars...)
	}
	s := method.Signature()
	text := types.TypeString(types.NewSignatureType(nil, nil, nil, unnamed(s.Params()), unnamed(s.Results()), s.Variadic()), nil)
	return strings.ReplaceAll(text, "uint8", "byte")
}

func isNamed(t types.Type, pkg, name string) bool {
	named, ok := t.(*types.Named)
	return ok && named.Obj().Name() == name && named.Obj().Pkg() != nil && named.Obj().Pkg().Path() == pkg
}

func isRawMessage(t types.Type) bool {
	// json.RawMessage is an alias of jsontext.Value since Go 1.27.
	return isNamed(t, "encoding/json", "RawMessage") || isNamed(t, "encoding/json/jsontext", "Value")
}

func isNumber(t types.Type) bool { return isNamed(t, "encoding/json", "Number") }

func isEmpty(t types.Type) bool { return isNamed(types.Unalias(t), sdkPath, "Empty") }

// isUpload reports whether t is *bridge.Upload.
func isUpload(t types.Type) bool {
	return isPointer(t) && isNamed(types.Unalias(deref(t)), sdkPath, "Upload")
}

// isUploads reports whether t is []*bridge.Upload.
func isUploads(t types.Type) bool {
	slice, ok := t.Underlying().(*types.Slice)
	return ok && isUpload(slice.Elem())
}

func isString(t types.Type) bool {
	basic, ok := t.Underlying().(*types.Basic)
	return ok && basic.Info()&types.IsString != 0
}
