package main

import (
	"errors"
	"fmt"
	"go/ast"
	"go/build"
	"go/parser"
	"go/scanner"
	"go/token"
	"go/types"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"golang.org/x/mod/modfile"
	"golang.org/x/tools/go/gcexportdata"
	"golang.org/x/tools/go/packages"
)

// sdkPath is the import path of the Go SDK. Its package is recognized by path, so import aliases
// do not matter.
const sdkPath = "github.com/nrmadi02/next-bridge/go"

// adHocPath is what the go command calls a package that is given as a list of files.
const adHocPath = "command-line-arguments"

// routePackage is the package of one route.go file.
type routePackage struct {
	file string // relative to the app root
	// path is the module path plus the folder. It is not a valid import path if the folder is [id].
	path      string
	moduleDir string
	files     []*ast.File // route.go first
	fileNames []string    // absolute, same order as files
	problems  []problem

	meta    *packages.Package // from the go command
	loadErr error
}

type problem struct {
	pos token.Position
	msg string
}

// sourcePackage is a package that was type-checked from source.
type sourcePackage struct {
	types    *types.Package
	info     *types.Info
	files    []*ast.File
	problems []problem
}

// loader holds what routes share. Everything except list must run in one goroutine.
type loader struct {
	root string // absolute, without symlinks
	fset *token.FileSet
	// metas has every package that a route depends on, by import path.
	metas map[string]*packages.Package
	// imports has the packages that routes are type-checked against, by import path. They come from
	// export data, except for packages that do not compile.
	imports map[string]*types.Package
	broken  map[string]*sourcePackage
	sources map[string]*sourcePackage
	// comments has the doc comments of struct fields, by absolute file name.
	comments map[string]map[fieldKey]string
}

func newLoader(root string) *loader {
	return &loader{
		root:     root,
		fset:     token.NewFileSet(),
		metas:    map[string]*packages.Package{},
		imports:  map[string]*types.Package{},
		broken:   map[string]*sourcePackage{},
		sources:  map[string]*sourcePackage{},
		comments: map[string]map[fieldKey]string{},
	}
}

// parseRoute parses route.go and the files next to it. It returns nil if the package does not use
// the SDK.
func (l *loader) parseRoute(file string) (*routePackage, error) {
	route := &routePackage{file: file}
	abs := filepath.Join(l.root, filepath.FromSlash(file))
	dir := filepath.Dir(abs)

	ctx := build.Default
	ctx.CgoEnabled = false // like Next
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	names := []string{abs}
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || name == filepath.Base(abs) || !strings.HasSuffix(name, ".go") ||
			strings.HasSuffix(name, "_test.go") || strings.HasPrefix(name, "zz_next_route_") {
			continue
		}
		// An error means that the header does not parse, which is reported below.
		if match, err := ctx.MatchFile(dir, name); match || err != nil {
			names = append(names, filepath.Join(dir, name))
		}
	}

	usesSDK := false
	for _, name := range names {
		source, err := os.ReadFile(name)
		if err != nil {
			return nil, err
		}
		syntax, err := parser.ParseFile(l.fset, name, source, parser.ParseComments)
		if err != nil {
			// Imports after the syntax error are missing from the tree.
			usesSDK = usesSDK || strings.Contains(string(source), `"`+sdkPath+`"`)
			var list scanner.ErrorList
			if errors.As(err, &list) {
				// The other errors are usually consequences.
				route.problems = append(route.problems, problem{list[0].Pos, list[0].Msg})
			} else {
				route.problems = append(route.problems, problem{token.Position{Filename: name, Line: 1}, err.Error()})
			}
		}
		usesSDK = usesSDK || importsSDK(syntax)
		route.files = append(route.files, syntax)
		route.fileNames = append(route.fileNames, name)
		l.comments[name] = fieldComments(l.fset, syntax)
	}
	if !usesSDK {
		return nil, nil
	}
	if match, err := ctx.MatchFile(dir, filepath.Base(abs)); !match && err == nil {
		route.problems = append(route.problems, problem{token.Position{Filename: abs, Line: 1}, "build constraints exclude this file"})
	}

	modulePath := ""
	route.moduleDir = l.root
	for folder := dir; ; folder = filepath.Dir(folder) {
		if data, err := os.ReadFile(filepath.Join(folder, "go.mod")); err == nil {
			route.moduleDir, modulePath = folder, modfile.ModulePath(data)
			break
		}
		if folder == filepath.Dir(folder) {
			break
		}
	}
	folder, err := filepath.Rel(route.moduleDir, dir)
	if err != nil {
		return nil, err
	}
	route.path = path.Join(modulePath, filepath.ToSlash(folder))
	return route, nil
}

// importsSDK also accepts a file that uses the name "bridge" without importing anything by that
// name. The import was probably removed by accident, and the route should not disappear silently.
func importsSDK(file *ast.File) bool {
	unresolved := slices.ContainsFunc(file.Unresolved, func(id *ast.Ident) bool { return id.Name == "bridge" })
	for _, spec := range file.Imports {
		importPath := strings.Trim(spec.Path.Value, "\"`")
		if importPath == sdkPath {
			return true
		}
		if spec.Name != nil && spec.Name.Name == "bridge" || spec.Name == nil && path.Base(importPath) == "bridge" {
			unresolved = false
		}
	}
	return unresolved
}

// list asks the go command for the dependencies of a route and their export data. The files are
// passed one by one, because a folder such as [id] is not a valid import path, and "file=route.go"
// would leave out the other files of such a folder.
func (r *routePackage) list() {
	pkgs, err := packages.Load(&packages.Config{
		Mode: packages.NeedName | packages.NeedFiles | packages.NeedCompiledGoFiles | packages.NeedImports |
			packages.NeedDeps | packages.NeedExportFile | packages.NeedModule,
		Dir: r.moduleDir,
		// The editor driver is only meant for gopls. Next builds without cgo.
		Env: append(os.Environ(), "GOPACKAGESDRIVER=off", "CGO_ENABLED=0"),
		// With -trimpath, export data has no usable file names.
		BuildFlags: []string{"-trimpath=false"},
	}, r.fileNames...)
	if err == nil && len(pkgs) != 1 {
		err = fmt.Errorf("the go command returned %d packages", len(pkgs))
	}
	if err != nil {
		r.loadErr = err
		return
	}
	r.meta = pkgs[0]
}

// check type-checks a route. The result is only usable if there are no problems.
func (l *loader) check(route *routePackage) *sourcePackage {
	packages.Visit([]*packages.Package{route.meta}, nil, func(meta *packages.Package) {
		if meta != route.meta && l.metas[meta.PkgPath] == nil {
			l.metas[meta.PkgPath] = meta
		}
	})
	if len(route.problems) > 0 {
		return &sourcePackage{problems: route.problems}
	}
	pkg := l.typeCheck(route.path, route.files, route.meta, false)
	pkg.problems = slices.DeleteFunc(pkg.problems, func(p problem) bool {
		return p.msg == "undefined: ParamValues" // generated by Next during the build
	})
	packages.Visit([]*packages.Package{route.meta}, nil, func(meta *packages.Package) {
		if broken := l.broken[meta.PkgPath]; broken != nil {
			pkg.problems = append(pkg.problems, broken.problems...)
		}
	})
	if len(pkg.problems) == 0 {
		// What is left are errors that only the go command knows, such as a forbidden import of an
		// internal package. Compiler output only repeats the type errors.
		for _, e := range route.meta.Errors {
			if !strings.HasPrefix(e.Msg, "# ") {
				pkg.problems = append(pkg.problems, listProblem(e, route.fileNames[0], route.moduleDir))
			}
		}
	}
	return pkg
}

func (l *loader) typeCheck(importPath string, files []*ast.File, meta *packages.Package, signaturesOnly bool) *sourcePackage {
	pkg := &sourcePackage{
		files: files,
		info: &types.Info{
			Types: map[ast.Expr]types.TypeAndValue{},
			Defs:  map[*ast.Ident]types.Object{},
			Uses:  map[*ast.Ident]types.Object{},
		},
	}
	config := types.Config{
		Importer:         importerFunc(func(path string) (*types.Package, error) { return l.importFrom(meta, path) }),
		IgnoreFuncBodies: signaturesOnly,
		FakeImportC:      true,
		Error: func(err error) {
			var e types.Error
			if errors.As(err, &e) {
				pkg.problems = append(pkg.problems, problem{l.fset.PositionFor(e.Pos, false), e.Msg})
			}
		},
	}
	pkg.types, _ = config.Check(importPath, l.fset, files, pkg.info) // errors are collected above
	return pkg
}

type importerFunc func(path string) (*types.Package, error)

func (f importerFunc) Import(path string) (*types.Package, error) { return f(path) }

func (l *loader) importFrom(from *packages.Package, importPath string) (*types.Package, error) {
	if importPath == "unsafe" {
		return types.Unsafe, nil
	}
	meta := from.Imports[importPath]
	if meta == nil {
		return nil, errors.New("package not found")
	}
	if pkg := l.imports[meta.PkgPath]; pkg != nil && pkg.Complete() {
		return pkg, nil
	}
	if meta.ExportFile != "" {
		file, err := os.Open(meta.ExportFile)
		if err != nil {
			return nil, err
		}
		defer file.Close()
		data, err := gcexportdata.NewReader(file)
		if err != nil {
			return nil, err
		}
		return gcexportdata.Read(data, l.fset, l.imports, meta.PkgPath)
	}
	// There is no export data for a package that does not compile. Checking it from source tells why.
	if broken, ok := l.broken[meta.PkgPath]; broken != nil {
		return broken.types, nil
	} else if ok {
		return nil, errors.New("import cycle not allowed")
	}
	if len(meta.CompiledGoFiles) == 0 {
		if len(meta.Errors) > 0 {
			return nil, errors.New(meta.Errors[0].Msg)
		}
		return nil, errors.New("package has no Go files")
	}
	l.broken[meta.PkgPath] = nil // in progress
	pkg := l.fromSource(meta, false)
	if len(pkg.problems) == 0 {
		for _, e := range meta.Errors {
			pkg.problems = append(pkg.problems, listProblem(e, meta.CompiledGoFiles[0], from.Dir))
		}
	}
	l.broken[meta.PkgPath] = pkg
	return pkg.types, nil
}

// source returns a dependency type-checked from source, for what export data does not have:
// initial values of variables and unexported constants.
func (l *loader) source(importPath string) *sourcePackage {
	if pkg := l.sources[importPath]; pkg != nil {
		return pkg
	}
	meta := l.metas[importPath]
	if meta == nil {
		return nil
	}
	pkg := l.fromSource(meta, true)
	l.sources[importPath] = pkg
	return pkg
}

func (l *loader) fromSource(meta *packages.Package, signaturesOnly bool) *sourcePackage {
	var files []*ast.File
	var problems []problem
	for _, name := range meta.CompiledGoFiles {
		file, err := parser.ParseFile(l.fset, name, nil, parser.SkipObjectResolution)
		var list scanner.ErrorList
		if errors.As(err, &list) {
			problems = append(problems, problem{list[0].Pos, list[0].Msg})
		} else if err != nil {
			problems = append(problems, problem{token.Position{Filename: name, Line: 1}, err.Error()})
		}
		if file != nil {
			files = append(files, file)
		}
	}
	pkg := l.typeCheck(meta.PkgPath, files, meta, signaturesOnly)
	if len(problems) > 0 {
		pkg.problems = problems // type errors would only be consequences
	}
	return pkg
}

// listProblem converts an error of the go command. Its position is "file:line:column", "-", or "".
func listProblem(e packages.Error, fallback, dir string) problem {
	pos := token.Position{Filename: fallback, Line: 1}
	if parts := strings.Split(e.Pos, ":"); len(parts) > 1 {
		if line, err := strconv.Atoi(parts[1]); err == nil {
			pos.Filename, pos.Line = parts[0], line
			if !filepath.IsAbs(pos.Filename) {
				pos.Filename = filepath.Join(dir, pos.Filename)
			}
		}
	}
	return problem{pos, e.Msg}
}

// isLocal reports whether a package belongs to the project and can change during development.
func isLocal(meta *packages.Package) bool {
	if meta.Module == nil || meta.PkgPath == sdkPath {
		return false
	}
	return meta.Module.Main || meta.Module.Replace != nil && meta.Module.Replace.Version == ""
}

// rel returns a path relative to the app root, with forward slashes.
func (l *loader) rel(name string) string {
	if rel, err := filepath.Rel(l.root, name); err == nil {
		name = rel
	}
	return filepath.ToSlash(name)
}
