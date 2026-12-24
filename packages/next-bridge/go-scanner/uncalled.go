package main

import (
	"fmt"
	"go/types"
	"reflect"
	"strings"
)

// checkUncalled warns about a method Validate of the types in the request. The SDK only calls the one
// of the request itself, which is where the others can be called. The user may call them somewhere else,
// such as in UnmarshalJSON or in the handler, so the warning only says what the SDK does.
func (s *routeScanner) checkUncalled(request types.Type, inputs []input) {
	// Also if it is not callable, which checkValidateMethod reports.
	if _, index, _ := types.LookupFieldOrMethod(request, true, nil, "Validate"); index != nil {
		return
	}
	u := &uncalledChecker{routeScanner: s, request: request, warned: map[string]bool{}, seen: map[string]bool{}}
	for _, in := range inputs {
		u.visit(in.v.Type(), access{expr: "r." + in.v.Name()}, nil, in.at)
	}
}

type uncalledChecker struct {
	*routeScanner
	request types.Type
	warned  map[string]bool // types that were reported
	seen    map[string]bool // types whose fields were visited, because a type may contain itself
}

// access is how a method of the request reaches a value.
type access struct {
	expr string
	// around has the loops and conditions that expr needs, from the outside in.
	around []string
}

func (a access) in(statement, expr string) access {
	return access{expr, append(a.around[:len(a.around):len(a.around)], statement)}
}

// visit looks at t and everything below it. If t is embedded, promoted is the method of the struct
// around it, which can be the one of t.
func (u *uncalledChecker) visit(t types.Type, a access, promoted *types.Func, at site) {
	t = types.Unalias(t)
	if pointer, ok := t.Underlying().(*types.Pointer); ok {
		if !u.enter(t) {
			return
		}
		target := types.Unalias(pointer.Elem())
		_, again := target.Underlying().(*types.Pointer)
		expr := a.expr
		// What Go does not do by itself: loop over a pointer, follow two of them, or call a method
		// through a named pointer type.
		if elem(target) != nil || again || !isPointer(t) {
			expr = "*" + expr
		}
		u.visit(target, a.in("if "+a.expr+" != nil", expr), promoted, at)
		return
	}

	named, isNamed := t.(*types.Named)
	method := validateMethod(t)
	if isNamed && !types.IsInterface(t) && method != nil && signatureOf(method) == "func() error" {
		if id := u.typeID(t); method != promoted && !u.warned[id] {
			u.warned[id] = true
			u.report(at, "warning", "uncalled-validate-method",
				fmt.Sprintf("next-bridge does not call the method Validate of %s. It only calls the one of the request type %s.",
					u.display(named), u.display(u.request)),
				u.hint(a))
		}
	} else {
		method = nil
	}
	// The SDK does not look into types with their own kind.
	if ownKind(t) != "" || !u.enter(t) {
		return
	}
	if item := elem(t); item != nil {
		u.visit(item, a.in("for _, item := range "+a.expr, "item"), nil, at)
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
		var outer *types.Func
		if v.Embedded() {
			outer = method
		}
		field := access{operand(a.expr) + "." + v.Name(), a.around}
		if v.Embedded() && !v.Exported() && v.Pkg() != u.self.types {
			field = a // other packages cannot use the name, only what the struct gets from it
		}
		u.visit(v.Type(), field, outer, u.siteOf(v, at))
	}
}

// enter reports whether t still has to be visited.
func (u *uncalledChecker) enter(t types.Type) bool {
	if _, ok := t.(*types.Named); !ok {
		return true
	}
	id := u.typeID(t)
	if u.seen[id] {
		return false
	}
	u.seen[id] = true
	return true
}

// hint returns code that can be copied.
func (u *uncalledChecker) hint(a access) string {
	call := operand(a.expr) + ".Validate()"
	body := "return " + call
	if len(a.around) > 0 {
		body = "if err := " + call + "; err != nil { return err }"
		for i := len(a.around) - 1; i >= 0; i-- {
			body = a.around[i] + " { " + body + " }"
		}
		body += "; return nil"
	}
	named, ok := u.request.(*types.Named)
	if !ok {
		return "Give the request a named type with a method that calls it: func (r Request) Validate() error { " + body + " }"
	}
	receiver := named.Obj().Name()
	if named.TypeParams().Len() == 0 {
		return "Call it in a method of the request type: func (r " + receiver + ") Validate() error { " + body + " }"
	}
	var params []string
	for param := range named.TypeParams().TypeParams() {
		params = append(params, param.Obj().Name())
	}
	// The code depends on where the type parameters are used.
	return "Call it in a method of the request type: func (r " + receiver + "[" + strings.Join(params, ", ") + "]) Validate() error. " +
		"For a value of a type parameter, add the method to its constraint."
}

// operand puts an expression in parentheses if a selector would otherwise bind more tightly.
func operand(expr string) string {
	if strings.HasPrefix(expr, "*") {
		return "(" + expr + ")"
	}
	return expr
}

// validateMethod returns the method Validate of t or *t, or nil.
func validateMethod(t types.Type) *types.Func {
	obj, _, _ := types.LookupFieldOrMethod(t, true, nil, "Validate")
	method, _ := obj.(*types.Func)
	return method
}
