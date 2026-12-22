package main

import (
	"cmp"
	"errors"
	"fmt"
	"go/token"
	"maps"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"

	"golang.org/x/tools/go/packages"
)

// scan reads the given route.go files. It only returns an error if the scanner cannot run.
func scan(root string, files []string) (*ScanResult, error) {
	root, err := filepath.Abs(root)
	if err != nil {
		return nil, err
	}
	// The go command may resolve symlinks in the paths that it returns.
	if root, err = filepath.EvalSymlinks(root); err != nil {
		return nil, err
	}

	l := newLoader(root)
	var routes []*routePackage
	for _, file := range slices.Compact(slices.Sorted(slices.Values(files))) {
		if !strings.HasPrefix(strings.TrimPrefix(file, "src/"), "app/api/") {
			return nil, fmt.Errorf("%s is not in app/api or src/app/api", file)
		}
		route, err := l.parseRoute(file)
		if err != nil {
			return nil, err
		}
		if route != nil {
			routes = append(routes, route)
		}
	}
	listAll(routes)

	result := &ScanResult{Version: 1, Routes: []*RouteIR{}, Types: map[string]*TypeDef{}, Diagnostics: []Diagnostic{}}
	watch := map[string]bool{}
	for _, route := range routes {
		if errors.Is(route.loadErr, exec.ErrNotFound) {
			return nil, route.loadErr
		}
		s := newRouteScanner(l, route)
		if route.loadErr != nil {
			s.reportProblems(append(route.problems, problem{token.Position{Filename: filepath.Join(root, filepath.FromSlash(route.file)), Line: 1}, route.loadErr.Error()}))
		} else {
			s.scan()
			packages.Visit([]*packages.Package{route.meta}, nil, func(meta *packages.Package) {
				if isLocal(meta) {
					watch[l.rel(meta.Dir)] = true
				}
			})
		}
		result.Routes = append(result.Routes, s.routes...)
		maps.Copy(result.Types, s.types)
		result.Diagnostics = append(result.Diagnostics, s.diagnostics...)
	}
	result.Watch = slices.AppendSeq([]string{}, maps.Keys(watch))
	slices.Sort(result.Watch)
	// Routes that share a type report the same problems in it.
	slices.SortFunc(result.Diagnostics, func(a, b Diagnostic) int {
		return cmp.Or(cmp.Compare(a.File, b.File), cmp.Compare(a.Line, b.Line), cmp.Compare(a.Code, b.Code),
			cmp.Compare(a.Message, b.Message), cmp.Compare(a.Hint, b.Hint))
	})
	result.Diagnostics = slices.Compact(result.Diagnostics)
	return result, nil
}

// listAll runs the go command for every route. One call with all routes would be faster, but it
// silently loses routes in dynamic folders.
func listAll(routes []*routePackage) {
	slots := make(chan struct{}, min(8, runtime.GOMAXPROCS(0)))
	var wg sync.WaitGroup
	for _, route := range routes {
		wg.Go(func() {
			slots <- struct{}{}
			defer func() { <-slots }()
			route.list()
		})
	}
	wg.Wait()
}
