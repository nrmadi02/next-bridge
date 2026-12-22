package main

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"go/parser"
	"go/token"
	"io"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"

	"golang.org/x/mod/modfile"
	"golang.org/x/tools/go/packages"
)

// The driver lets gopls understand the folders of Next routes. By itself, gopls asks "go list", which
// rejects folders such as [id] because they are not valid import paths. The driver gives them a valid
// virtual path, adds the ParamValues function that Next only generates during a build, and maps the
// result back to the real files. It implements the protocol of GOPACKAGESDRIVER in
// golang.org/x/tools/go/packages.

// stubName starts with a prefix that Next reserves.
const (
	generatedPrefix = "zz_next_route_"
	stubName        = generatedPrefix + "handler.go"
)

// stub and the idea of a packages driver for route folders are derived from Morph
// (https://github.com/morphtools/morph), Copyright (c) 2026 Edoardo Ranghieri, MIT License.
// The license is in THIRD_PARTY_NOTICES.
const stub = `package %s

import "net/http"

// ParamValues returns decoded route parameters, including individual catch-all segments.
// Next generates the real helper when it compiles the route.
func ParamValues(r *http.Request, name string) []string { return nil }
`

var (
	invalidChar    = regexp.MustCompile(`[^a-zA-Z0-9._~-]`)
	virtualSegment = regexp.MustCompile(`\bnb_(?:[0-9a-f]{2})+\b`)
)

// driver answers one question of gopls.
type driver struct {
	app string // the folder with next.config
	cwd string // the folder that is open in the editor, or one in it

	overlay map[string][]byte // content by virtual path
	real    map[string]string // real path by virtual path
	dirs    map[string]string // real path by virtual path, for folders that go list rejects
}

// drive reads a packages.DriverRequest and writes a packages.DriverResponse. All paths must be spelled
// like those of the editor, so symlinks are not resolved.
func drive(app, cwd string, patterns []string, in io.Reader, out io.Writer) error {
	var req packages.DriverRequest
	if err := json.NewDecoder(in).Decode(&req); err != nil {
		return fmt.Errorf("reading the request: %w", err)
	}
	d := &driver{app: app, cwd: cwd, overlay: map[string][]byte{}, real: map[string]string{}, dirs: map[string]string{}}
	for _, base := range []string{"app", "src/app"} {
		if err := d.addRoutes(filepath.Join(app, base)); err != nil {
			return err
		}
	}
	// Files that are not saved yet.
	for path, data := range req.Overlay {
		d.add(path, data)
	}

	res := packages.DriverResponse{Compiler: "gc", Arch: runtime.GOARCH}
	seen := map[string]bool{}
	groups := d.group(patterns)
	for _, dir := range slices.Sorted(maps.Keys(groups)) {
		pkgs, err := packages.Load(&packages.Config{
			// Only metadata, because gopls type-checks the source itself.
			Mode:       req.Mode &^ (packages.NeedTypes | packages.NeedSyntax | packages.NeedTypesInfo | packages.NeedTypesSizes),
			Dir:        dir,
			Env:        append(os.Environ(), "GOPACKAGESDRIVER=off"),
			BuildFlags: req.BuildFlags,
			Tests:      req.Tests,
			Overlay:    d.overlay,
		}, groups[dir]...)
		if err != nil {
			return err
		}
		for _, pkg := range pkgs {
			if !isRejected(pkg) && !slices.Contains(res.Roots, pkg.ID) {
				res.Roots = append(res.Roots, pkg.ID)
			}
		}
		packages.Visit(pkgs, nil, func(pkg *packages.Package) {
			if !isRejected(pkg) && !seen[pkg.ID] {
				seen[pkg.ID] = true
				d.restore(pkg)
				res.Packages = append(res.Packages, pkg)
			}
		})
	}
	return json.NewEncoder(out).Encode(res)
}

// isRejected reports whether pkg is only the error for a real [id] folder, which a wildcard also finds.
func isRejected(pkg *packages.Package) bool {
	return len(pkg.GoFiles) == 0 && len(pkg.Errors) > 0 && strings.Contains(pkg.Errors[0].Msg, "malformed import path")
}

// virtual replaces the folders in a path that are not valid in an import path.
func (d *driver) virtual(path string) string {
	rel, err := filepath.Rel(d.app, path)
	if err != nil || !filepath.IsLocal(rel) {
		return path
	}
	segments := strings.Split(rel, string(filepath.Separator))
	for i, segment := range segments[:len(segments)-1] {
		if invalidChar.MatchString(segment) {
			segments[i] = "nb_" + hex.EncodeToString([]byte(segment))
		}
	}
	return filepath.Join(d.app, filepath.Join(segments...))
}

func (d *driver) add(path string, data []byte) {
	virtual := d.virtual(path)
	d.overlay[virtual], d.real[virtual] = data, path
	if virtual != path {
		d.dirs[filepath.Dir(virtual)] = filepath.Dir(path)
	}
}

// addRoutes adds the Go files below folder that go list cannot find, and a stub for each route.
func (d *driver) addRoutes(folder string) error {
	return filepath.WalkDir(folder, func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() || !strings.HasSuffix(path, ".go") {
			return nil // for example if there is no src/app
		}
		// Next writes these next to a route while it compiles it.
		if strings.HasPrefix(entry.Name(), generatedPrefix) {
			return nil
		}
		if d.virtual(path) != path {
			data, err := os.ReadFile(path)
			if errors.Is(err, fs.ErrNotExist) {
				return nil
			}
			if err != nil {
				return err
			}
			d.add(path, data)
		}
		if entry.Name() == "route.go" {
			return d.addStub(path)
		}
		return nil
	})
}

func (d *driver) addStub(route string) error {
	file, err := parser.ParseFile(token.NewFileSet(), route, nil, parser.PackageClauseOnly)
	if err != nil {
		return nil // gopls reports the syntax error
	}
	data := fmt.Appendf(nil, stub, file.Name.Name)
	virtual := filepath.Join(filepath.Dir(d.virtual(route)), stubName)
	rel, err := filepath.Rel(d.app, virtual)
	if err != nil {
		return err
	}
	// gopls reads the file after the driver has finished, so it has to exist.
	path := filepath.Join(d.app, ".next-bridge/cache/editor", rel)
	if old, err := os.ReadFile(path); err != nil || string(old) != string(data) {
		if err := writeFile(path, data); err != nil {
			return err
		}
	}
	d.overlay[virtual], d.real[virtual] = data, path
	return nil
}

// writeFile never leaves a half-written file for another driver or gopls.
func writeFile(path string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	file, err := os.CreateTemp(filepath.Dir(path), "*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	_, err = file.Write(data)
	if err := errors.Join(err, file.Close()); err != nil {
		return err
	}
	return os.Rename(file.Name(), path)
}

// group returns the patterns for go list by the folder to run it in. The go command only knows the
// packages of one module, but a monorepo that is open in the editor can have several.
func (d *driver) group(patterns []string) map[string][]string {
	groups := map[string][]string{}
	add := func(dir, pattern string) {
		if !slices.Contains(groups[dir], pattern) {
			groups[dir] = append(groups[dir], pattern)
		}
	}
	for _, pattern := range patterns {
		if file, ok := strings.CutPrefix(pattern, "file="); ok {
			file = d.abs(file)
			add(d.moduleDir(filepath.Dir(file)), "file="+d.virtual(file))
			continue
		}
		folder, wildcard := strings.CutSuffix(pattern, "/...")
		if !filepath.IsAbs(folder) && folder != "." && !strings.HasPrefix(folder, "./") && !strings.HasPrefix(folder, "../") {
			add(d.moduleOfImport(folder), pattern)
			continue
		}
		folder = d.abs(folder)
		// The last segment counts too.
		virtual := filepath.Dir(d.virtual(filepath.Join(folder, "x")))
		if !wildcard {
			add(d.moduleDir(folder), virtual)
			continue
		}
		module := findModule(folder)
		if module != "" {
			add(module, virtual+"/...")
		}
		if isInside(folder, d.app) {
			if appModule := d.moduleDir(d.app); appModule != module {
				add(appModule, d.app+"/...")
			}
		}
		for virtual, real := range d.dirs {
			if isInside(folder, real) {
				add(d.moduleDir(real), virtual)
			}
		}
	}
	return groups
}

func (d *driver) abs(path string) string {
	if filepath.IsAbs(path) {
		return filepath.Clean(path)
	}
	return filepath.Join(d.cwd, path)
}

// moduleDir returns the folder of the go.mod that applies to folder.
func (d *driver) moduleDir(folder string) string {
	if module := findModule(folder); module != "" {
		return module
	}
	return d.app
}

// moduleOfImport returns the folder of the module that has a package, or of the app for packages that
// every module has, such as "builtin".
func (d *driver) moduleOfImport(path string) string {
	best, length := "", 0
	check := func(dir string) {
		data, err := os.ReadFile(filepath.Join(dir, "go.mod"))
		if err != nil {
			return
		}
		module := modfile.ModulePath(data)
		if (path == module || strings.HasPrefix(path, module+"/")) && len(module) > length {
			best, length = dir, len(module)
		}
	}
	check(d.moduleDir(d.app))
	check(d.moduleDir(d.cwd))
	// Only the first segment of a path outside the standard library has a dot.
	if first, _, _ := strings.Cut(path, "/"); best == "" && strings.Contains(first, ".") {
		_ = filepath.WalkDir(d.cwd, func(path string, entry fs.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			name := entry.Name()
			if entry.IsDir() && path != d.cwd && (name == "node_modules" || strings.HasPrefix(name, ".")) {
				return filepath.SkipDir
			}
			if name == "go.mod" {
				check(filepath.Dir(path))
			}
			return nil
		})
	}
	if best == "" {
		return d.moduleDir(d.app)
	}
	return best
}

func findModule(folder string) string {
	for {
		if info, err := os.Stat(filepath.Join(folder, "go.mod")); err == nil && !info.IsDir() {
			return folder
		}
		parent := filepath.Dir(folder)
		if parent == folder {
			return ""
		}
		folder = parent
	}
}

func isInside(parent, child string) bool {
	rel, err := filepath.Rel(parent, child)
	return err == nil && filepath.IsLocal(rel)
}

// restore replaces the virtual paths in pkg with the real ones.
func (d *driver) restore(pkg *packages.Package) {
	for _, files := range []*[]string{&pkg.GoFiles, &pkg.CompiledGoFiles, &pkg.OtherFiles, &pkg.IgnoredFiles, &pkg.EmbedFiles} {
		var restored []string
		for _, file := range *files {
			if real, ok := d.real[file]; ok {
				file = real
			} else if strings.HasPrefix(filepath.Base(file), generatedPrefix) {
				continue // The stub takes its place, and Next deletes it soon.
			}
			restored = append(restored, file)
		}
		*files = restored
	}
	for i := range pkg.Errors {
		problem := &pkg.Errors[i]
		for virtual, real := range d.real {
			if rest, ok := strings.CutPrefix(problem.Pos, virtual+":"); ok {
				problem.Pos = real + ":" + rest
				break
			}
		}
		problem.Msg = virtualSegment.ReplaceAllStringFunc(problem.Msg, func(segment string) string {
			name, _ := hex.DecodeString(strings.TrimPrefix(segment, "nb_"))
			return string(name)
		})
	}
}
