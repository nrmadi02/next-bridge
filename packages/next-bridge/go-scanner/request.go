package main

import (
	"fmt"
	"go/types"
	"reflect"
	"slices"
	"strings"
)

// input is a field of the request struct.
type input struct {
	Field
	source string // "path", "query", "form", or "body"
	at     site
	v      *types.Var
}

// request fills in what depends on the request type. It returns false if there is no usable type.
func (s *routeScanner) request(route *RouteIR, handler *types.Func, t types.Type) bool {
	at := s.at(handler.Pos())
	request := &RequestType{Kind: "request", Path: []Field{}, Query: []Field{}, Form: []Field{}}
	route.Go.Request = request
	if isEmpty(t) {
		s.checkPath(route, request, nil, at)
		route.Go.Request = &TypeRef{Kind: "empty"}
		return true
	}
	t = types.Unalias(t)
	if kind := ownKind(t); kind == "upload" || kind == "file" {
		s.reportFile(kind, at)
		return false
	}
	fields, ok := t.Underlying().(*types.Struct)
	if !ok {
		s.report(at, "error", "invalid-handler",
			fmt.Sprintf("The request type %s is not a struct.", s.display(t)),
			"Use a struct, or bridge.Empty if the operation has no input.")
		return false
	}
	if named, ok := t.(*types.Named); ok {
		at = s.siteOf(named.Obj(), at)
	}
	s.checkValidateMethod(t, at)

	s.inRequest = true
	defer func() { s.inRequest = false }()
	inputs := s.inputs(fields, embedding{}, at, map[string]bool{})
	s.checkRules(t, at)
	s.checkUncalled(t, inputs)
	seen := map[string]bool{}
	for _, in := range inputs {
		if in.source != "form" || !isUpload(in.v.Type()) && !isUploads(in.v.Type()) {
			s.checkDirection(in.v.Type(), in.at, seen)
		}
	}

	s.checkPath(route, request, inputs, at)
	names := map[string]string{} // source by name
	first := map[string]site{}   // position by source
	for _, in := range inputs {
		if _, ok := first[in.source]; !ok {
			first[in.source] = in.at
		}
		if other, ok := names[in.Name]; ok {
			s.report(in.at, "error", "duplicate-input-name",
				fmt.Sprintf("The %s field %s is named %q, like a %s field of the same request.", in.source, in.v.Name(), in.Name, other),
				"Rename one of them. The caller passes all of them in one object.")
			continue
		}
		names[in.Name] = in.source
		switch in.source {
		case "query":
			request.Query = append(request.Query, in.Field)
		case "form":
			request.Form = append(request.Form, in.Field)
		case "body":
			request.Body = &in.Field
			route.Body = true
		}
	}

	query, hasQuery := first["query"]
	form, hasForm := first["form"]
	body, hasBody := first["body"]
	switch {
	case hasForm:
		route.Input = "form"
	case hasQuery:
		route.Input = "query"
	}
	if hasQuery && hasForm {
		s.report(form, "error", "query-with-form",
			fmt.Sprintf("The request has form fields and also query fields (line %d).", query.Line),
			"Use form tags for all of them, or none.")
	}
	if route.Method == "GET" {
		if hasBody {
			s.report(body, "error", "body-not-allowed", "A GET request cannot have a body.", "Use query fields, or another method.")
		}
		if hasForm {
			s.report(form, "error", "body-not-allowed", "A GET request cannot have a form.", "Use query fields, or another method.")
		}
	} else if hasBody && hasForm {
		s.report(body, "error", "body-not-allowed", "A request cannot have both a JSON body and a form.",
			"Move the body fields into the form, or remove the form tags.")
	}
	return true
}

// inputs collects the fields of the request struct, including those of embedded structs.
func (s *routeScanner) inputs(t *types.Struct, outer embedding, at site, seen map[string]bool) []input {
	var found []input
	for i := range t.NumFields() {
		v := t.Field(i)
		tag := reflect.StructTag(t.Tag(i))
		at := s.siteOf(v, at)
		source, value := "", ""
		for _, name := range []string{"path", "query", "form"} {
			if text, ok := tag.Lookup(name); ok {
				source, value = name, text
				break
			}
		}
		leaf, _ := peel(v.Type(), nil)
		kind := ownKind(leaf)
		embedded, isStruct := types.Unalias(deref(v.Type())).Underlying().(*types.Struct)
		switch {
		case source != "":
			parts := strings.Split(value, ",")
			if parts[0] == "" || !v.Exported() {
				s.report(at, "error", "invalid-handler",
					fmt.Sprintf("Field %s has a %s tag, but the tag has no name or the field is not exported.", v.Name(), source),
					fmt.Sprintf("Write an exported field with a name in the tag, such as %s:\"name\".", source))
				continue
			}
			field := s.field(v, parts[0], parts[1:], tag, false, at)
			field.Request.Optional = field.Request.Optional || outer.optional
			field.Conditional = outer.conditional
			switch {
			case source == "form" && (isUpload(v.Type()) || isUploads(v.Type())):
				s.checkUploadRules(v, field.Validate, at)
			case kind == "upload" || kind == "file":
				s.reportFile(kind, at)
			default:
				s.checkText(v, field.Type, source, at)
			}
			found = append(found, input{field, source, at, v})
		case v.Exported() && v.Name() != "Body" && (kind == "upload" || kind == "file"):
			s.reportFile(kind, at)
		case v.Embedded() && isStruct:
			s.checkEmbedded(v, at)
			if id := s.typeID(deref(v.Type())); !seen[id] {
				seen[id] = true
				found = append(found, s.inputs(embedded, outer.in(v, tag), at, seen)...)
			}
		case v.Name() == "Body":
			field := s.field(v, "body", nil, tag, true, at)
			field.Response = nil
			field.Request.Optional = field.Request.Optional || outer.optional
			field.Conditional = outer.conditional
			found = append(found, input{field, "body", at, v})
		case v.Exported():
			s.report(at, "warning", "untagged-request-field",
				fmt.Sprintf("Field %s is never filled in, because it has no path, query, or form tag.", v.Name()),
				"Add a tag, or move the field into Body.")
		}
	}
	return found
}

// checkText reports types that cannot be read from a URL or form: only scalars and slices of them can.
func (s *routeScanner) checkText(v *types.Var, t *TypeRef, source string, at site) {
	t = s.resolve(t)
	if t.Kind == "array" && t.Length == nil {
		t = s.resolve(t.Items)
	}
	if slices.Contains([]string{"string", "boolean", "integer", "float", "enum", "time", "text"}, t.Kind) {
		return
	}
	for _, d := range s.diagnostics {
		if d.Code == "unsupported-type" && d.File == at.File && d.Line == at.Line {
			return // already reported by ref
		}
	}
	s.report(at, "error", "unsupported-type",
		fmt.Sprintf("Field %s has the type %s, which a %s value cannot contain.", v.Name(), s.display(v.Type()), source),
		"Use a string, number, boolean, or time, or a slice of them. Move other types into Body.")
}

// resolve follows references to named types.
func (s *routeScanner) resolve(t *TypeRef) *TypeRef {
	for t.Kind == "ref" {
		t = s.types[t.ID].Type
	}
	return t
}

// checkPath matches the path fields with the dynamic folders, and fills in request.Path.
func (s *routeScanner) checkPath(route *RouteIR, request *RequestType, inputs []input, at site) {
	fields := map[string]input{}
	for _, in := range inputs {
		if in.source != "path" {
			continue
		}
		i := slices.IndexFunc(route.Params, func(param RouteParam) bool { return param.Name == in.Name })
		if i < 0 {
			s.report(in.at, "error", "path-param-mismatch",
				fmt.Sprintf("Field %s has the tag path:%q, but the route %s has no such folder.", in.v.Name(), in.Name, route.Path),
				fmt.Sprintf("Rename the tag, or move route.go into a folder [%s].", in.Name))
			continue
		}
		isList := !in.Pointer && s.resolve(in.Type).Kind == "array"
		if isCatchAll := route.Params[i].CatchAll != false; isCatchAll != isList {
			hint := "Use a type that is not a slice, or rename the folder to [..." + in.Name + "]."
			if isCatchAll {
				hint = "Use []string."
			}
			s.report(in.at, "error", "path-param-mismatch",
				fmt.Sprintf("Field %s has the type %s, which does not match the folder of %q in %s.", in.v.Name(), s.display(in.v.Type()), in.Name, route.Path), hint)
		}
		if _, ok := fields[in.Name]; !ok {
			fields[in.Name] = in
		}
	}
	for _, param := range route.Params {
		in, ok := fields[param.Name]
		if !ok {
			example := "string"
			if param.CatchAll != false {
				example = "[]string"
			}
			s.report(at, "error", "path-param-mismatch",
				fmt.Sprintf("The route %s has the parameter %q, but the request has no field for it.", route.Path, param.Name),
				fmt.Sprintf("Add a field of type %s with the tag path:%q to the request struct.", example, param.Name))
			continue
		}
		in.Request.Optional = in.Request.Optional || param.CatchAll == "optional"
		request.Path = append(request.Path, in.Field)
	}
}

// checkValidateMethod reports a method Validate that the SDK does not call. It calls the method on a
// request value, so a method of *T is not found.
func (s *routeScanner) checkValidateMethod(t types.Type, at site) {
	obj, index, _ := types.LookupFieldOrMethod(t, true, nil, "Validate")
	if obj == nil && index != nil {
		s.report(at, "error", "invalid-validate-method",
			"More than one embedded struct has a Validate, so none of them is called.",
			fmt.Sprintf("Declare func (r %s) Validate() error, and call them there.", s.display(t)))
		return
	}
	method, ok := obj.(*types.Func)
	if !ok {
		return
	}
	embedded := t
	for _, i := range index[:len(index)-1] {
		v := deref(embedded).Underlying().(*types.Struct).Field(i)
		if embedded = types.Unalias(v.Type()); isPointer(embedded) {
			s.report(s.siteOf(method, at), "error", "invalid-validate-method",
				fmt.Sprintf("Validate comes from the embedded pointer %s, which is nil if the request has none of its fields.", v.Name()),
				fmt.Sprintf("Embed %s without a pointer, or declare func (r %s) Validate() error.", v.Name(), s.display(t)))
			return
		}
	}
	at = s.siteOf(method, at)
	if signatureOf(method) != "func() error" {
		s.report(at, "error", "invalid-validate-method",
			fmt.Sprintf("Validate has the signature %s, so it is never called.", s.display(method.Signature())),
			"Write it as Validate() error.")
	} else if types.NewMethodSet(t).Lookup(nil, "Validate") == nil {
		s.report(at, "error", "invalid-validate-method",
			"Validate has a pointer receiver, so it is never called.",
			fmt.Sprintf("Write it as func (r %s) Validate() error.", s.display(t)))
	}
}
