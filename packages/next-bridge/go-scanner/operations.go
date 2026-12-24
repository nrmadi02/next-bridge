package main

import (
	"fmt"
	"go/ast"
	"go/constant"
	"go/token"
	"go/types"
	"slices"
	"strings"
)

// routeScanner finds the operations of one route.
type routeScanner struct {
	converter
	routes []*RouteIR
	// declarations has the functions and variables of the route package.
	declarations map[types.Object]ast.Node
	// descriptions has the doc comments of the functions of the route package.
	descriptions map[types.Object]string
}

func newRouteScanner(l *loader, route *routePackage) *routeScanner {
	return &routeScanner{converter: converter{
		loader: l, route: route, types: map[string]*TypeDef{}, checked: map[string]bool{},
	}}
}

func (s *routeScanner) reportProblems(problems []problem) {
	for _, p := range problems {
		message, details, _ := strings.Cut(p.msg, "\n")
		hint := strings.TrimSpace(details)
		if hint == "" {
			hint = "Fix the Go code. No operations are generated for this route until it compiles."
		}
		s.report(site{s.rel(p.pos.Filename), p.pos.Line}, "error", "invalid-source", message, hint)
	}
}

func (s *routeScanner) scan() {
	s.self = s.check(s.route)
	if len(s.self.problems) > 0 {
		s.reportProblems(s.self.problems)
		return
	}

	s.declarations = map[types.Object]ast.Node{}
	s.descriptions = map[types.Object]string{}
	for _, file := range s.self.files {
		for _, decl := range file.Decls {
			switch decl := decl.(type) {
			case *ast.FuncDecl:
				s.descriptions[s.self.info.Defs[decl.Name]] = commentText(decl.Doc)
				if decl.Body != nil {
					s.declarations[s.self.info.Defs[decl.Name]] = decl.Body
				}
			case *ast.GenDecl:
				for _, spec := range decl.Specs {
					if spec, ok := spec.(*ast.ValueSpec); ok {
						for _, name := range spec.Names {
							s.declarations[s.self.info.Defs[name]] = spec
						}
					}
				}
			}
		}
	}

	// Next only looks for HTTP functions in route.go.
	for _, decl := range s.self.files[0].Decls {
		switch decl := decl.(type) {
		case *ast.FuncDecl:
			if decl.Recv == nil && decl.Body != nil && isMethod(decl.Name.Name) {
				s.scanFunc(decl)
			}
		case *ast.GenDecl:
			for _, spec := range decl.Specs {
				spec, ok := spec.(*ast.ValueSpec)
				if !ok {
					continue
				}
				for _, name := range spec.Names {
					if !isMethod(name.Name) {
						continue
					}
					if builder := s.usedBuilder(spec, map[types.Object]bool{}); builder != "" {
						s.report(s.at(name.Pos()), "error", "invalid-handler",
							fmt.Sprintf("%s is a variable, but Next requires a function.", name.Name),
							fmt.Sprintf("Write func %s(w http.ResponseWriter, r *http.Request) { bridge.%s(...)(w, r) }.", name.Name, builder))
					}
				}
			}
		}
	}
}

func isMethod(name string) bool {
	return isSupportedMethod(name) || name == "HEAD" || name == "OPTIONS"
}

func isSupportedMethod(name string) bool {
	return slices.Contains([]string{"GET", "POST", "PUT", "PATCH", "DELETE"}, name)
}

func (s *routeScanner) scanFunc(decl *ast.FuncDecl) {
	method := decl.Name.Name
	var calls []*ast.CallExpr
	uses := 0
	builder := ""
	ast.Inspect(decl.Body, func(n ast.Node) bool {
		switch n := n.(type) {
		case *ast.CallExpr:
			if builderOf(objectOf(s.self.info, n.Fun)) != "" {
				calls = append(calls, n)
			}
		case *ast.Ident:
			if name := builderOf(s.self.info.Uses[n]); name != "" {
				builder = name
				uses++
			}
		}
		return true
	})
	if uses == 0 {
		if builder = s.usedBuilder(decl.Body, map[types.Object]bool{}); builder == "" {
			return // a plain Next route handler
		}
	}

	source := s.at(decl.Name.Pos())
	switch {
	case !isSupportedMethod(method):
		s.report(source, "error", "invalid-handler",
			fmt.Sprintf("%s cannot be an operation.", method), fmt.Sprintf("Use bridge.%s in GET, POST, PUT, PATCH, or DELETE.", builder))
		return
	case uses == 0:
		s.report(source, "error", "invalid-handler",
			fmt.Sprintf("%s uses bridge.%s through another declaration, where it is not found.", method, builder),
			fmt.Sprintf("Call bridge.%s directly in the body of %s.", builder, method))
		return
	case len(calls) != 1 || uses != 1:
		s.report(source, "error", "invalid-handler",
			fmt.Sprintf("%s must contain exactly one call of bridge.Handle, bridge.Stream, or bridge.File.", method),
			"Move the condition into the handler function.")
		return
	}
	handler, ok := s.handlerFunc(calls[0], builder)
	if !ok {
		return
	}

	pattern, namespace, params := routePath(s.route.file)
	route := &RouteIR{
		Runtime: "go", Kind: builders[builder], Method: method, Path: pattern, Namespace: namespace, Name: handler.Name(),
		Params: params, Input: "none", Description: s.descriptions[handler], Source: source,
	}
	signature := s.self.info.TypeOf(calls[0].Args[0]).Underlying().(*types.Signature)
	if !s.request(route, handler, signature.Params().At(1).Type()) {
		return
	}
	at := s.at(handler.Pos())
	switch builder {
	case "Stream":
		emitter := signature.Params().At(2).Type().Underlying().(*types.Signature)
		chunk := emitter.Params().At(0).Type()
		if isEmpty(chunk) {
			s.report(at, "error", "invalid-handler",
				fmt.Sprintf("The chunks of %s are bridge.Empty, which has no JSON value.", handler.Name()),
				"Use another chunk type, such as a struct. The end of the stream is sent without a chunk.")
		}
		route.Go.Response = s.output(chunk, fmt.Sprintf("A chunk of %s", handler.Name()), at)
	case "File":
		route.Go.Response = &TypeRef{Kind: "file"}
	default:
		response := signature.Results().At(0).Type()
		route.Go.Response = s.output(response, fmt.Sprintf("The response of %s", handler.Name()), at)
	}
	route.Go.Errors, route.Guard = s.options(calls[0], builder)
	s.routes = append(s.routes, route)
}

// output converts a response, a chunk of a stream, or the data of an error.
func (s *routeScanner) output(t types.Type, subject string, at site) *TypeRef {
	if isEmpty(t) {
		return &TypeRef{Kind: "empty"}
	}
	s.warnPrecision(subject, t, false, false, at)
	s.checkDirection(t, at, map[string]bool{})
	return s.ref(t, nil, at)
}

// builders maps the SDK functions that make an operation to its kind.
var builders = map[string]string{"Handle": "json", "Stream": "stream", "File": "file"}

// builderOf returns the name of obj if it is one of the builders, or "".
func builderOf(obj types.Object) string {
	if obj != nil && builders[obj.Name()] != "" && isSDKFunc(obj, obj.Name()) {
		return obj.Name()
	}
	return ""
}

// usedBuilder returns the first builder that node uses, also through other declarations of the
// package, or "".
func (s *routeScanner) usedBuilder(node ast.Node, seen map[types.Object]bool) string {
	found := ""
	ast.Inspect(node, func(n ast.Node) bool {
		if id, ok := n.(*ast.Ident); ok && found == "" {
			obj := s.self.info.Uses[id]
			if found = builderOf(obj); found != "" {
				return false
			}
			if decl := s.declarations[obj]; decl != nil && !seen[obj] {
				seen[obj] = true
				found = s.usedBuilder(decl, seen)
			}
		}
		return found == ""
	})
	return found
}

// handlerFunc returns the function passed to a builder, which gives the operation its name.
func (s *routeScanner) handlerFunc(call *ast.CallExpr, builder string) (*types.Func, bool) {
	arg := ast.Unparen(call.Args[0])
	at := s.at(arg.Pos())
	if _, ok := arg.(*ast.FuncLit); ok {
		s.report(at, "error", "anonymous-handler",
			"The handler is an anonymous function, so the operation has no name.",
			"Declare a named function in this package and pass it to bridge."+builder+".")
		return nil, false
	}
	handler, ok := objectOf(s.self.info, arg).(*types.Func)
	if !ok || handler.Pkg() != s.self.types || handler.Signature().Recv() != nil {
		s.report(at, "error", "invalid-handler",
			"The first argument of bridge."+builder+" must be the name of a function in this package.",
			"Declare a function in this package that calls the other one, and pass it to bridge."+builder+".")
		return nil, false
	}
	return handler, true
}

// objectOf returns what an expression such as f, pkg.F, or f[T] refers to, or nil.
func objectOf(info *types.Info, expr ast.Expr) types.Object {
	switch expr := ast.Unparen(expr).(type) {
	case *ast.Ident:
		return info.Uses[expr]
	case *ast.SelectorExpr:
		return info.Uses[expr.Sel]
	case *ast.IndexExpr:
		return objectOf(info, expr.X)
	case *ast.IndexListExpr:
		return objectOf(info, expr.X)
	}
	return nil
}

func isSDKFunc(obj types.Object, name string) bool {
	f, ok := obj.(*types.Func)
	return ok && f.Name() == name && f.Pkg() != nil && f.Pkg().Path() == sdkPath && f.Signature().Recv() == nil
}

// options returns the domain errors and the names of the guards in a call of a builder.
func (s *routeScanner) options(build *ast.CallExpr, builder string) (errors []ErrorIR, guard string) {
	errors = []ErrorIR{}
	unclear := func(option ast.Expr, message string) {
		s.report(s.at(option.Pos()), "error", "unresolved-error", message,
			"Write each option in the call of bridge."+builder+", such as bridge.Before(auth.RequireUser) or bridge.WithErrors(ErrX), "+
				"or as a package variable that has this value from the start and is never changed.")
	}
	if build.Ellipsis != token.NoPos {
		unclear(build.Args[len(build.Args)-1], "The options of bridge."+builder+" cannot be read from a slice.")
		return errors, ""
	}
	var guards []string
	seen := map[errorKey]bool{}
	for _, option := range build.Args[1:] {
		pkg, expr := s.initialValue(s.self, option)
		call, ok := expr.(*ast.CallExpr)
		if !ok {
			unclear(option, "It is not clear what this option does.")
			continue
		}
		// Not a conversion such as bridge.Option(x), which would hide the option in it.
		f, ok := objectOf(pkg.info, call.Fun).(*types.Func)
		switch {
		case !ok || !isSDK(f):
			unclear(option, "It is not clear what this option does.")
		case isSDKFunc(f, "WithErrors"):
			for _, def := range s.errors(pkg, call, option) {
				if id := (errorKey{def.Source, def.Code}); !seen[id] {
					seen[id] = true
					errors = append(errors, def)
				}
			}
		case isSDKFunc(f, "Before"):
			// Naming a guard that does not run is worse than an error.
			if s.changes(option) {
				unclear(option, fmt.Sprintf("The option %s is changed later, so it is not clear which guard runs.", types.ExprString(option)))
				continue
			}
			guards = append(guards, s.guardName(pkg, call.Args[0]))
		}
	}
	return errors, strings.Join(guards, ", ")
}

type errorKey struct {
	SourceLocation
	code string
}

// errors returns the domain errors in call, a call of bridge.WithErrors in pkg that option refers to.
func (s *routeScanner) errors(pkg *sourcePackage, call *ast.CallExpr, option ast.Expr) []ErrorIR {
	var found []ErrorIR
	unresolved := func(expr ast.Expr, message string) {
		s.report(s.at(expr.Pos()), "error", "unresolved-error", message,
			"Declare the error as a package variable, var ErrX = bridge.DefineError[T](\"X\", 409) with constant arguments, and list it in bridge.WithErrors.")
	}
	if call.Ellipsis != token.NoPos {
		unresolved(option, "The arguments of bridge.WithErrors cannot be read from a slice.")
		return nil
	}
	for _, arg := range call.Args {
		at := arg
		if pkg != s.self {
			at = option
		}
		def, ok := s.errorDef(pkg, arg)
		if !ok {
			unresolved(at, fmt.Sprintf("The code, status, or data type of %s cannot be determined.", types.ExprString(arg)))
			continue
		}
		if def.Code == "" || def.Status < 400 || def.Status > 599 {
			s.report(s.at(at.Pos()), "error", "invalid-handler",
				fmt.Sprintf("The error %s has the code %q and the status %d.", types.ExprString(arg), def.Code, def.Status),
				"Use a code that is not empty and a status between 400 and 599.")
			continue
		}
		found = append(found, def)
	}
	return found
}

const inlineGuard = "(inline)"

// guardName returns the name of a guard as other files of the app would write it: auth.RequireUser, or
// requireUser if it is declared in the route package. Everything that has no such name, also a local
// variable, is "(inline)".
func (s *routeScanner) guardName(pkg *sourcePackage, expr ast.Expr) string {
	expr = ast.Unparen(expr)
	switch e := expr.(type) {
	case *ast.IndexExpr, *ast.IndexListExpr:
		// A generic function with type arguments, and not an element of a slice.
		if f, ok := objectOf(pkg.info, e).(*types.Func); !ok || f.Signature().TypeParams().Len() == 0 {
			return inlineGuard
		}
	case *ast.SelectorExpr:
		if id, ok := e.X.(*ast.Ident); ok {
			if _, ok := pkg.info.Uses[id].(*types.PkgName); ok {
				break
			}
		}
		// A method or a field of a package variable.
		if owner := s.guardName(pkg, e.X); owner != inlineGuard {
			return owner + "." + e.Sel.Name
		}
		return inlineGuard
	case *ast.Ident:
	default:
		return inlineGuard
	}
	obj := objectOf(pkg.info, expr)
	if obj == nil || obj.Pkg() == nil || obj.Parent() != obj.Pkg().Scope() {
		return inlineGuard
	}
	if obj.Pkg() == s.self.types {
		return obj.Name()
	}
	return obj.Pkg().Name() + "." + obj.Name()
}

// changes reports whether a package variable behind option gets another value, as far as the package
// of the variable and the route package show it.
func (s *routeScanner) changes(option ast.Expr) bool {
	changed := false
	s.followVariables(s.self, option, func(owner *sourcePackage, v *types.Var) {
		changed = changed || assigns(s.self, v) || owner != s.self && assigns(owner, v)
	})
	return changed
}

// assigns reports whether pkg assigns to the package variable v or takes its address.
func assigns(pkg *sourcePackage, v *types.Var) bool {
	is := func(expr ast.Expr) bool {
		if obj := objectOf(pkg.info, expr); obj != nil {
			// Not the same object if one of the packages comes from export data.
			return obj.Name() == v.Name() && obj.Pkg() != nil && obj.Pkg().Path() == v.Pkg().Path() && obj.Parent() == obj.Pkg().Scope()
		}
		// The functions of other packages are not type-checked, so only the name is known.
		id, ok := ast.Unparen(expr).(*ast.Ident)
		return ok && id.Name == v.Name() && pkg.types.Path() == v.Pkg().Path()
	}
	found := false
	for _, file := range pkg.files {
		ast.Inspect(file, func(n ast.Node) bool {
			switch n := n.(type) {
			case *ast.AssignStmt:
				found = found || n.Tok != token.DEFINE && slices.ContainsFunc(n.Lhs, is)
			case *ast.UnaryExpr:
				found = found || n.Op == token.AND && is(n.X)
			}
			return !found
		})
	}
	return found
}

func isSDK(obj types.Object) bool {
	return obj != nil && obj.Pkg() != nil && obj.Pkg().Path() == sdkPath
}

func (s *routeScanner) errorDef(pkg *sourcePackage, expr ast.Expr) (ErrorIR, bool) {
	pkg, expr = s.initialValue(pkg, expr)
	call, ok := expr.(*ast.CallExpr)
	if !ok || !isSDKFunc(objectOf(pkg.info, call.Fun), "DefineError") || len(call.Args) != 2 {
		return ErrorIR{}, false
	}
	code, status := pkg.info.Types[call.Args[0]].Value, pkg.info.Types[call.Args[1]].Value
	def, ok := types.Unalias(pkg.info.TypeOf(call)).(*types.Named)
	if code == nil || code.Kind() != constant.String || status == nil || !ok || def.TypeArgs().Len() != 1 {
		return ErrorIR{}, false
	}
	number, ok := constant.Int64Val(constant.ToInt(status))
	if !ok {
		return ErrorIR{}, false
	}
	source := s.at(call.Pos())
	text := constant.StringVal(code)
	data := s.output(def.TypeArgs().At(0), "The data of "+text, source)
	return ErrorIR{Code: text, Status: number, Data: data, Source: source}, true
}

// initialValue follows package variables, also into other packages, to the expression that
// initializes them. It returns expr itself if that is not a package variable.
func (s *routeScanner) initialValue(pkg *sourcePackage, expr ast.Expr) (*sourcePackage, ast.Expr) {
	return s.followVariables(pkg, expr, func(*sourcePackage, *types.Var) {})
}

// followVariables is initialValue, and calls visit for each variable, with the package that declares it.
func (s *routeScanner) followVariables(pkg *sourcePackage, expr ast.Expr, visit func(*sourcePackage, *types.Var)) (*sourcePackage, ast.Expr) {
	for range 10 { // enough for aliases of aliases, and ends if the code is cyclic
		expr = ast.Unparen(expr)
		v, ok := objectOf(pkg.info, expr).(*types.Var)
		if !ok || v.Pkg() == nil || v.Parent() != v.Pkg().Scope() {
			break
		}
		owner := pkg
		if v.Pkg() != pkg.types {
			if owner = s.source(v.Pkg().Path()); owner == nil {
				break
			}
		}
		value := initializer(owner, v.Name())
		if value == nil {
			break
		}
		visit(owner, v)
		pkg, expr = owner, value
	}
	return pkg, expr
}

func initializer(pkg *sourcePackage, name string) ast.Expr {
	for _, file := range pkg.files {
		for _, decl := range file.Decls {
			decl, ok := decl.(*ast.GenDecl)
			if !ok || decl.Tok != token.VAR {
				continue
			}
			for _, spec := range decl.Specs {
				spec := spec.(*ast.ValueSpec)
				for i, id := range spec.Names {
					if id.Name == name && len(spec.Values) == len(spec.Names) {
						return spec.Values[i]
					}
				}
			}
		}
	}
	return nil
}
