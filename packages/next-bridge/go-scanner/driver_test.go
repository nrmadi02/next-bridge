package main

import (
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"golang.org/x/tools/go/packages"
)

// The tests let go/packages run this test program as the driver, like gopls does.
func TestMain(m *testing.M) {
	if app := os.Getenv("NEXT_BRIDGE_TEST_APP"); app != "" {
		os.Args = append([]string{os.Args[0], "driver", app}, os.Args[1:]...)
		main()
		return
	}
	os.Exit(m.Run())
}

const (
	dynamicRoute = `package route

import (
	"net/http"

	"example.com/web/internal/shared"
)

func GET(w http.ResponseWriter, r *http.Request) {
	var item shared.Item = load(ParamValues(r, "id"))
	_ = item
}
`
	sibling = `package route

import "example.com/web/internal/shared"

func load(values []string) shared.Item { return shared.Item{Name: values[0]} }
`
	plainRoute = `package plain

import "net/http"

func GET(w http.ResponseWriter, r *http.Request) { _ = ParamValues(r, "id") }
`
)

// monorepo has an app in apps/web, and a module that has nothing to do with it.
func monorepo(t *testing.T, app string) string {
	t.Helper()
	root := t.TempDir()
	write := func(name, content string) {
		t.Helper()
		if err := writeFile(filepath.Join(root, filepath.FromSlash(name)), []byte(content)); err != nil {
			t.Fatal(err)
		}
	}
	write("apps/web/go.mod", "module example.com/web\n\ngo 1.26.0\n")
	write("apps/web/internal/shared/shared.go", "package shared\n\ntype Item struct{ Name string }\n")
	write("apps/web/"+app+"/api/post/[id]/route.go", dynamicRoute)
	write("apps/web/"+app+"/api/post/[id]/load.go", sibling)
	write("apps/web/"+app+"/api/files/[...path]/route.go", dynamicRoute)
	write("apps/web/"+app+"/api/files/[...path]/load.go", sibling)
	write("apps/web/"+app+"/api/plain/route.go", plainRoute)
	// Next leaves these while it compiles. They declare ParamValues again.
	generated := "package plain\n\nimport \"net/http\"\n\nfunc ParamValues(*http.Request, string) []string { return nil }\n"
	write("apps/web/"+app+"/api/plain/zz_next_route_handler.go", generated)
	write("apps/web/"+app+"/api/plain/zz_next_route_other.go", generated)
	write("apps/web/"+app+"/api/post/[id]/zz_next_route_other.go", strings.Replace(generated, "plain", "route", 1))
	write("services/mail/go.mod", "module example.com/mail\n\ngo 1.26.0\n")
	write("services/mail/mail.go", "package mail\n\nimport \"example.com/mail/smtp\"\n\nvar _ = smtp.Port\n")
	write("services/mail/smtp/smtp.go", "package smtp\n\nconst Port = 25\n")
	return root
}

// load type-checks what the driver returns, and gives the packages by their folder below root.
func load(t *testing.T, root, dir string, overlay map[string][]byte, patterns ...string) map[string]*packages.Package {
	t.Helper()
	program, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	pkgs, err := packages.Load(&packages.Config{
		Mode: packages.NeedName | packages.NeedFiles | packages.NeedCompiledGoFiles | packages.NeedImports |
			packages.NeedDeps | packages.NeedTypes | packages.NeedSyntax | packages.NeedTypesInfo,
		Dir:     filepath.Join(root, dir),
		Env:     append(os.Environ(), "GOPACKAGESDRIVER="+program, "NEXT_BRIDGE_TEST_APP="+filepath.Join(root, "apps/web"), "GOWORK=off"),
		Overlay: overlay,
	}, patterns...)
	if err != nil {
		t.Fatal(err)
	}
	result := map[string]*packages.Package{}
	for _, pkg := range pkgs {
		if len(pkg.GoFiles) == 0 {
			t.Errorf("%s has no files: %v", pkg.ID, pkg.Errors)
			continue
		}
		rel, _ := filepath.Rel(root, filepath.Dir(pkg.GoFiles[0]))
		result[filepath.ToSlash(rel)] = pkg
	}
	return result
}

func noErrors(t *testing.T, pkgs map[string]*packages.Package) {
	t.Helper()
	for folder, pkg := range pkgs {
		for _, err := range pkg.Errors {
			t.Errorf("%s: %v", folder, err)
		}
	}
}

func TestDriverWorkspace(t *testing.T) {
	t.Parallel()
	for _, app := range []string{"app", "src/app"} {
		for _, dir := range []string{"apps/web", "."} {
			t.Run(app+" from "+dir, func(t *testing.T) {
				t.Parallel()
				root := monorepo(t, app)
				pkgs := load(t, root, dir, nil, "./...")
				noErrors(t, pkgs)
				got := slices.Sorted(maps.Keys(pkgs))
				want := []string{
					"apps/web/" + app + "/api/files/[...path]", "apps/web/" + app + "/api/plain",
					"apps/web/" + app + "/api/post/[id]", "apps/web/internal/shared",
				}
				slices.Sort(want)
				if !slices.Equal(got, want) {
					t.Errorf("got %q, want %q", got, want)
				}
			})
		}
	}
}

func TestDriverFile(t *testing.T) {
	t.Parallel()
	root := monorepo(t, "app")
	for _, dir := range []string{"apps/web", ".", "apps/web/app/api"} {
		for _, folder := range []string{"apps/web/app/api/post/[id]", "apps/web/app/api/files/[...path]", "apps/web/app/api/plain"} {
			t.Run(dir+" "+folder, func(t *testing.T) {
				t.Parallel()
				pkgs := load(t, root, dir, nil, "file="+filepath.Join(root, folder, "route.go"))
				noErrors(t, pkgs)
				if len(pkgs) != 1 || pkgs[folder] == nil {
					t.Errorf("got %v", pkgs)
				}
			})
		}
	}
}

func TestDriverOtherModule(t *testing.T) {
	t.Parallel()
	root := monorepo(t, "app")
	for _, pattern := range []string{"file=" + filepath.Join(root, "services/mail/mail.go"), "example.com/mail", filepath.Join(root, "services/mail")} {
		pkgs := load(t, root, ".", nil, pattern)
		noErrors(t, pkgs)
		if len(pkgs) != 1 || pkgs["services/mail"] == nil {
			t.Errorf("%s: got %v", pattern, pkgs)
		}
	}
	// Both modules in one question.
	pkgs := load(t, root, ".", nil, "example.com/mail", "file="+filepath.Join(root, "apps/web/app/api/post/[id]/route.go"))
	noErrors(t, pkgs)
	if len(pkgs) != 2 {
		t.Errorf("got %v", pkgs)
	}
}

func TestDriverErrors(t *testing.T) {
	t.Parallel()
	root := monorepo(t, "app")
	file := filepath.Join(root, "apps/web/app/api/post/[id]/route.go")

	// Only in the editor, not saved.
	overlay := map[string][]byte{file: []byte(dynamicRoute + "\nvar _ int = \"text\"\n")}
	pkg := load(t, root, "apps/web", overlay, "file="+file)["apps/web/app/api/post/[id]"]
	if pkg == nil || len(pkg.Errors) != 1 || !strings.HasPrefix(pkg.Errors[0].Pos, file+":14:") {
		t.Fatalf("got %+v", pkg.Errors)
	}

	overlay = map[string][]byte{file: []byte(strings.Replace(dynamicRoute, "internal/shared", "internal/missing", 1))}
	pkg = load(t, root, "apps/web", overlay, "file="+file)["apps/web/app/api/post/[id]"]
	if pkg == nil || len(pkg.Errors) == 0 {
		t.Fatalf("got %+v", pkg)
	}
	text := fmt.Sprint(pkg.Errors)
	if !strings.Contains(text, file+":6:2") || strings.Contains(text, "nb_") {
		t.Errorf("got %s", text)
	}
}

func TestDriverInvalidRequest(t *testing.T) {
	t.Parallel()
	if err := drive(t.TempDir(), t.TempDir(), nil, strings.NewReader(""), io.Discard); err == nil {
		t.Error("want an error")
	}
}
