package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
)

const fixtures = "../test/fixtures/ir"

// routeFiles returns the route.go files below root, relative to it.
func routeFiles(t *testing.T, root string) []string {
	t.Helper()
	var files []string
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err == nil && d.Name() == "route.go" {
			rel, _ := filepath.Rel(root, path)
			files = append(files, filepath.ToSlash(rel))
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return files
}

// runJSON runs the program like the emitter does.
func runJSON(t *testing.T, root string, files []string) []byte {
	t.Helper()
	input, err := json.Marshal(Input{Root: root, Files: files})
	if err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	if err := run(bytes.NewReader(input), &out); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func decode[T any](t *testing.T, data []byte) T {
	t.Helper()
	var value T
	if err := json.Unmarshal(data, &value); err != nil {
		t.Fatal(err)
	}
	return value
}

// app is the result for all routes in testdata/app. Scanning them once keeps the tests fast.
var app = sync.OnceValues(func() (*ScanResult, error) {
	root := filepath.Join("testdata", "app")
	var files []string
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err == nil && d.Name() == "route.go" {
			files = append(files, filepath.ToSlash(strings.TrimPrefix(path, root+string(filepath.Separator))))
		}
		return err
	})
	if err != nil {
		return nil, err
	}
	return scan(root, files)
})

func scanApp(t *testing.T) *ScanResult {
	t.Helper()
	result, err := app()
	if err != nil {
		t.Fatal(err)
	}
	return result
}

func operation(t *testing.T, name string) *RouteIR {
	t.Helper()
	for _, route := range scanApp(t).Routes {
		if route.Name == name {
			return route
		}
	}
	t.Fatalf("operation %s is missing", name)
	return nil
}

func TestEmptyInput(t *testing.T) {
	t.Parallel()
	got := string(runJSON(t, t.TempDir(), nil))
	want := `{"version":1,"routes":[],"types":{},"diagnostics":[],"watch":[]}` + "\n"
	if got != want {
		t.Fatalf("got %s, want %s", got, want)
	}
}

func TestInvalidInput(t *testing.T) {
	t.Parallel()
	for _, input := range []string{
		``, `{"root":"testdata/none","files":[]}`, `{"root":"testdata/app","files":["app/api/none/route.go"]}`,
		`{"root":"testdata/app","files":["internal/route.go"]}`,
	} {
		var out strings.Builder
		if err := run(strings.NewReader(input), &out); err == nil || out.Len() > 0 {
			t.Errorf("%s: got error %v and output %q", input, err, out.String())
		}
	}
}

func TestFixtures(t *testing.T) {
	t.Parallel()
	names, err := filepath.Glob(filepath.Join(fixtures, "*.go.json"))
	if err != nil || len(names) == 0 {
		t.Fatalf("no fixtures: %v", err)
	}
	for _, name := range names {
		t.Run(filepath.Base(name), func(t *testing.T) {
			t.Parallel()
			data, err := os.ReadFile(name)
			if err != nil {
				t.Fatal(err)
			}
			want := decode[struct{ Scan map[string]any }](t, data).Scan
			file := want["routes"].([]any)[0].(map[string]any)["source"].(map[string]any)["file"].(string)
			got := decode[map[string]any](t, runJSON(t, filepath.Join(fixtures, "go"), []string{file}))
			for _, scan := range []map[string]any{want, got} {
				for _, d := range scan["diagnostics"].([]any) {
					delete(d.(map[string]any), "message")
					delete(d.(map[string]any), "hint")
				}
			}
			if !reflect.DeepEqual(got, want) {
				a, _ := json.MarshalIndent(got, "", " ")
				b, _ := json.MarshalIndent(want, "", " ")
				t.Errorf("got %s\nwant %s", a, b)
			}
		})
	}
}

func TestRoutePath(t *testing.T) {
	t.Parallel()
	type entry struct {
		File      string       `json:"file"`
		Path      string       `json:"path"`
		Namespace []string     `json:"namespace"`
		Params    []RouteParam `json:"params"`
	}
	data, err := os.ReadFile(filepath.Join(fixtures, "route-paths.json"))
	if err != nil {
		t.Fatal(err)
	}
	cases := append(decode[[]entry](t, data),
		entry{"app/api/@slot/users/route.go", "/api/users", []string{"users"}, []RouteParam{}},
		entry{"app/(a)/api/(b)/@c/users/route.go", "/api/users", []string{"users"}, []RouteParam{}},
		entry{"app/api/%5Finternal/route.go", "/api/_internal", []string{"_internal"}, []RouteParam{}},
		entry{"app/api/a%5Fb/[%5Fid]/route.go", "/api/a_b/[_id]", []string{"a_b"}, []RouteParam{{"_id", false}}},
		entry{"app/api/a--b-1c-é/route.go", "/api/a--b-1c-é", []string{"aB1cÉ"}, []RouteParam{}},
	)
	for _, want := range cases {
		path, namespace, params := routePath(want.File)
		if got := (entry{want.File, path, namespace, params}); !reflect.DeepEqual(got, want) {
			t.Errorf("got %v, want %v", got, want)
		}
	}
}

var wantComment = regexp.MustCompile(`// want ([a-z0-9 -]+)`)

// TestDiagnostics compares all diagnostics of testdata/app with the "// want" comments in its code.
func TestDiagnostics(t *testing.T) {
	t.Parallel()
	want := map[string]int{}
	for _, dir := range []string{"app", "shared"} {
		err := filepath.WalkDir(filepath.Join("testdata", dir), func(path string, d fs.DirEntry, err error) error {
			if err != nil || !strings.HasSuffix(path, ".go") {
				return err
			}
			data, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			rel, _ := filepath.Rel(filepath.Join("testdata", "app"), path)
			for i, line := range strings.Split(string(data), "\n") {
				if match := wantComment.FindStringSubmatch(line); match != nil {
					for _, code := range strings.Fields(match[1]) {
						want[fmt.Sprintf("%s:%d %s", filepath.ToSlash(rel), i+1, code)]++
					}
				}
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	warnings := []string{"int64-precision", "custom-json-marshaler", "enum-without-oneof", "validate-without-omitempty", "untagged-request-field", "uncalled-validate-method"}
	got := map[string]int{}
	for _, d := range scanApp(t).Diagnostics {
		key := fmt.Sprintf("%s:%d %s", d.File, d.Line, d.Code)
		got[key]++
		if want[key] == 0 {
			t.Errorf("unexpected %s: %s", key, d.Message)
		}
		severity := "error"
		if slices.Contains(warnings, d.Code) {
			severity = "warning"
		}
		if d.Severity != severity || d.Message == "" || d.Hint == "" {
			t.Errorf("incomplete diagnostic: %+v", d)
		}
	}
	for key, count := range want {
		if got[key] != count {
			t.Errorf("got %d times %s, want %d", got[key], key, count)
		}
	}
}

// ts renders a type like the emitter would, to keep the expected values short. Kinds that are a
// string in TypeScript have the kind as a suffix.
func ts(t *TypeRef, response bool) string {
	switch t.Kind {
	case "string", "boolean", "unknown":
		return t.Kind
	case "integer", "float":
		return t.Format
	case "time", "text", "bytes":
		return "string<" + t.Kind + ">"
	case "enum":
		return `"` + strings.Join(t.Values.([]string), `"|"`) + `"`
	case "array":
		if t.Length != nil {
			return fmt.Sprintf("%s[%d]", ts(t.Items, response), *t.Length)
		}
		return ts(t.Items, response) + "[]"
	case "map":
		return "Record<" + ts(t.Values.(*TypeRef), response) + ">"
	case "nullable":
		return "(" + ts(t.Type, response) + "|null)"
	case "ref":
		return strings.ReplaceAll(t.ID, "example.com/app/", "")
	case "struct":
		var fields []string
		for _, f := range t.Fields {
			fields = append(fields, tsField(f, response))
		}
		return "{" + strings.Join(fields, "; ") + "}"
	}
	return t.Kind
}

func tsField(f Field, response bool) string {
	presence := f.Request
	if response {
		presence = *f.Response
	}
	text := f.Name
	if presence.Optional {
		text += "?"
	}
	text += ": "
	if f.Quoted {
		text += "quoted "
	}
	text += ts(f.Type, response)
	if presence.Nullable {
		text += "|null"
	}
	return text
}

func TestTypeTable(t *testing.T) {
	t.Parallel()
	const route = "app/api/table."
	// The second value is the response, if it differs from the request.
	want := [][]string{
		// Embedded structs
		{"promoted: string"}, {"hint?: string"}, {"deep?: string[]"},
		{"named: " + route + "Named"},
		// Scalars
		{"str: string"}, {"bool: boolean"}, {"int8: int8"}, {"byte: uint8"}, {"uint32: uint32"}, {"rune: int32"},
		{"float32: float32"}, {"int: int"}, {"uint: uint"}, {"int64: int64"},
		{"uint64?: uint64|null", "uint64: uint64|null"}, {"int64s: int64[]"},
		{"int64String: quoted int64"},
		{"uint64String?: quoted uint64|null", "uint64String: quoted uint64|null"},
		{"sliceIgnored: string[]"}, {"duration: time.Duration"},
		{"time: string<time>"}, {"bytes: string<bytes>"}, {"hash: string<bytes>"}, {"octets: string<bytes>"},
		{"array: uint8[4]"},
		// Containers and named types
		{"slice: string[]"}, {"matrix: int32[][]"}, {"ptrs: (" + route + "Inner|null)[]"},
		{"map: Record<" + route + "Inner>"}, {"mapKey: Record<(int32|null)>"},
		{"userId: " + route + "UserID"}, {"tags: " + route + "Tags"},
		// Pointers, omitempty, and omitzero
		{"ptr?: string|null", "ptr: string|null"}, {"ptrPtr?: (string|null)|null", "ptrPtr: (string|null)|null"},
		{"ptrEmpty?: string|null", "ptrEmpty?: string"},
		{"ptrZero?: " + route + "Inner|null", "ptrZero?: " + route + "Inner"},
		{"strEmpty?: string"}, {"sliceEmpty?: string[]"}, {"mapEmpty?: Record<string>"},
		{"structEmpty?: " + route + "Inner", "structEmpty: " + route + "Inner"},
		{"timeEmpty?: string<time>", "timeEmpty: string<time>"}, {"textEmpty?: string<text>", "textEmpty: string<text>"},
		{"structZero?: " + route + "Inner"}, {"timeZero?: string<time>"}, {"strZero?: string"},
		// Types with their own JSON
		{"any: unknown"}, {"raw: unknown"}, {"number: json.Number"}, {"text: string<text>"}, {"addrs: string<text>[]"},
		{"custom: unknown"}, {"big: (unknown|null)[]"}, {"notJson: " + route + "NotJSON"},
		// Enums
		{`oneof: "a"|"b c"`}, {`oneofPtr?: "a"|"b"|null`, `oneofPtr: "a"|"b"|null`}, {`oneofDive: "a"|"b"[][]`},
		{`oneofMap: Record<"v">`}, {`oneofTags: "a"|"b"[]`}, {"oneofInt: int32"}, {"oneofOr: string"},
		{"oneofNoDive: string[]"}, {"color: " + route + "Color"}, {"colors: (" + route + "Color|null)[]"},
		{`colorOneof: "red"`}, {"level: internal/domain.Level"},
		// Recursive, generic, and foreign types
		{"tree: " + route + "Tree"}, {"list: " + route + "List"},
		{"pair: " + route + "Pair[" + route + "UserID,[]" + route + "Inner]"},
		{"pairAlias: " + route + "Pair[" + route + "UserID,[]" + route + "Inner]"},
		{"pairColor: " + route + "Pair[" + route + "Color,map[string]*" + route + "Color]"},
		{"product: internal/domain.Product"},
		{"anonymous: {a?: {b: string}|null}", "anonymous: {a: {b: string}|null}"}, {"nothing: {}"},
		// Names
		{"NoTag: string"}, {"NoName?: string"}, {"BadName: string"}, {"-: string"},
		{"namedPtr?: " + route + "InnerPtr|null", "namedPtr: " + route + "InnerPtr|null"},
	}
	echo := operation(t, "echo")
	body := echo.Go.Request.(*RequestType).Body
	if body.Type.ID != echo.Go.Response.ID {
		t.Errorf("request %v and response %v differ", body.Type, echo.Go.Response)
	}
	fields := scanApp(t).Types[body.Type.ID].Type.Fields
	if len(fields) != len(want) {
		t.Errorf("got %d fields, want %d", len(fields), len(want))
	}
	for i := range min(len(fields), len(want)) {
		if got := tsField(fields[i], false); got != want[i][0] {
			t.Errorf("request: got %s, want %s", got, want[i][0])
		}
		if got := tsField(fields[i], true); got != want[i][len(want[i])-1] {
			t.Errorf("response: got %s, want %s", got, want[i][len(want[i])-1])
		}
	}
}

// Whether the rules of a field run can depend on the struct that it is promoted from.
func TestConditional(t *testing.T) {
	t.Parallel()
	conditional := func(fields []Field) string {
		var names []string
		for _, f := range fields {
			if f.Conditional {
				names = append(names, f.Name)
			}
		}
		return strings.Join(names, " ")
	}
	request := operation(t, "embedded").Go.Request.(*RequestType)
	if got := conditional(request.Query); got != "deep pointed tagged" {
		t.Errorf("query: got %q", got)
	}
	body := request.Body.Type.Fields
	if got := conditional(body); got != "deep pointed tagged" {
		t.Errorf("body: got %q", got)
	}
	list := body[len(body)-1].Type.Items
	if got := conditional(scanApp(t).Types[list.ID].Type.Fields); got != "deep pointed tagged" {
		t.Errorf("named struct: got %q", got)
	}
	if request.Body.Conditional {
		t.Error("the body is conditional")
	}
	if !operation(t, "pointerBody").Go.Request.(*RequestType).Body.Conditional {
		t.Error("the body of an embedded pointer is not conditional")
	}
}

func TestNamedTypes(t *testing.T) {
	t.Parallel()
	const route = "app/api/table."
	defs := map[string]*TypeDef{}
	for id, def := range scanApp(t).Types {
		defs[strings.ReplaceAll(id, "example.com/app/", "")] = def
	}
	for id, want := range map[string]string{
		route + "UserID": "string",
		route + "Tags":   "string[]",
		route + "Color":  `"red"|"dark blue"`,
		route + "List":   route + "List[]",
		route + "Tree": "{children: " + route + "Tree[]; parent: " + route + "Tree|null; byName: Record<(" +
			route + "Tree|null)>}",
		route + "Pair[" + route + "UserID,[]" + route + "Inner]": "{key: " + route + "UserID; value: " + route +
			"Inner[]; list: " + route + "Inner[][]}",
		"internal/domain.Level":                    `"low"|"hidden"|"high"`,
		"internal/domain.Product":                  "{name: string; price: example.com/shared/money.Price; level: internal/domain.Level}",
		"app/api/(group)/@slot/%5Fmy-folder.Inner": "{Other: boolean}",
		"app/api/table.Inner":                      "{value: string}",
	} {
		def := defs[id]
		if def == nil {
			t.Errorf("%s is missing", id)
		} else if got := ts(def.Type, true); got != want {
			t.Errorf("%s: got %s, want %s", id, got, want)
		}
	}
	pair := scanApp(t).Types["example.com/app/"+route+"Pair[example.com/app/"+route+"UserID,[]example.com/app/"+route+"Inner]"]
	if pair.Name != "Pair" || pair.Package != "example.com/app/app/api/table" || len(pair.TypeArgs) != 2 ||
		ts(pair.TypeArgs[1], true) != route+"Inner[]" {
		t.Errorf("got %+v", pair)
	}
	// Types with their own kind are never listed.
	for id := range scanApp(t).Types {
		if strings.HasSuffix(id, ".Text") || strings.HasSuffix(id, ".Hash") || strings.HasSuffix(id, "Req") || strings.Contains(id, "next-bridge/go") {
			t.Errorf("%s should not be listed", id)
		}
	}
}

func TestResponses(t *testing.T) {
	t.Parallel()
	for name, want := range map[string]string{
		"ptr": "(app/api/table.Inner|null)", "scalar": "int64", "list": "empty", "generic": "int32", "show": "string",
	} {
		if got := ts(operation(t, name).Go.Response, true); got != want {
			t.Errorf("%s: got %s, want %s", name, got, want)
		}
	}
}

func TestStreams(t *testing.T) {
	t.Parallel()
	var got []string
	for _, route := range scanApp(t).Routes {
		if route.Path != "/api/streams/chunks" {
			if route.Kind != "json" && !strings.HasPrefix(route.Path, "/api/files/") && !strings.HasPrefix(route.Path, "/api/builders/") &&
				route.Path != "/api/guards/names" &&
				route.Path != "/api/uploads/invalid" {
				t.Errorf("%s %s has the kind %s", route.Method, route.Path, route.Kind)
			}
			continue
		}
		got = append(got, fmt.Sprintf("%s %s %s %s %d", route.Kind, route.Method, route.Name, ts(route.Go.Response, true), len(route.Go.Errors)))
	}
	slices.Sort(got)
	want := []string{
		"stream GET numbers int64 0",
		"stream PATCH generic (boolean|null) 1",
		"stream POST nothing empty 0",
		"stream PUT colors app/api/streams/chunks.Chunk 0",
	}
	if !slices.Equal(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
}

func TestFiles(t *testing.T) {
	t.Parallel()
	var got []string
	for _, route := range scanApp(t).Routes {
		if route.Path == "/api/files/more" || route.Path == "/api/builders/file" {
			got = append(got, fmt.Sprintf("%s %s %s %s %s %v %d", route.Kind, route.Method, route.Name, ts(route.Go.Response, true),
				route.Input, route.Body, len(route.Go.Errors)))
		}
	}
	slices.Sort(got)
	want := []string{
		"file DELETE fileBody file query true 0",
		"file GET get file form true 0",
		"file GET plain file none false 0",
		"file PATCH alias file none false 1",
		"file PATCH fileForm file form false 0",
		"file POST both file form true 0",
		"file POST convert file form false 0",
		"file PUT query file form false 0",
	}
	if !slices.Equal(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
}

func TestGuards(t *testing.T) {
	t.Parallel()
	for name, want := range map[string]string{
		"guardNone": "", "guardOther": "auth.RequireUser", "guardSame": "requireUser", "guardFunc": "check",
		"guardSeveral": "auth.RequireUser, check",
		"guardMethod":  "auth.Default.Require", "guardField": "service.Admin", "guardLiteral": "(inline)",
		"guardCall": "(inline), (inline)", "guardLocal": "(inline)",
		"guardVariable": "auth.RequireUser", "guardAlias": "auth.RequireUser", "guardElement": "(inline)", "guardGeneric": "auth.Allow",
	} {
		if got := operation(t, name).Guard; got != want {
			t.Errorf("%s: got %q, want %q", name, got, want)
		}
	}
	// A result without a guard has no such key.
	if data, err := json.Marshal(operation(t, "guardNone")); err != nil || strings.Contains(string(data), "guard\"") {
		t.Errorf("got %s, %v", data, err)
	}
}

// The advice has to fit guards too, not only errors.
func TestUnclearOptions(t *testing.T) {
	t.Parallel()
	found := 0
	for _, d := range scanApp(t).Diagnostics {
		if d.File == "app/api/guards/unclear/route.go" {
			found++
			if !strings.Contains(d.Hint, "bridge.Before") || !strings.Contains(d.Hint, "bridge.WithErrors") {
				t.Errorf("line %d: got the hint %q", d.Line, d.Hint)
			}
		}
	}
	if found != 5 {
		t.Errorf("got %d diagnostics", found)
	}
}

func TestUploads(t *testing.T) {
	t.Parallel()
	want := []string{
		"one: upload pointer", "required: upload pointer", "empty?: upload pointer", "zero?: upload pointer", "alias: upload pointer",
		"many: upload[]", "few: upload[]", "maybe?: upload[]", "named: app/api/uploads.Files", "either?: upload pointer", "link: string",
		"skipped: upload pointer", "embedded?: upload pointer",
	}
	var got []string
	for _, f := range operation(t, "save").Go.Request.(*RequestType).Form {
		text := tsField(f, false)
		if f.Pointer {
			text += " pointer"
		}
		got = append(got, text)
	}
	if !slices.Equal(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
	if got := ts(scanApp(t).Types["example.com/app/app/api/uploads.Files"].Type, false); got != "upload[]" {
		t.Errorf("Files is %s", got)
	}
}

// TestSDKNames checks that a diagnostic names the function that the code uses.
func TestSDKNames(t *testing.T) {
	t.Parallel()
	const all = "bridge.Handle, bridge.Stream, or bridge.File"
	names := regexp.MustCompile(all + `|bridge\.(Handle|Stream|File)\b`)
	seen := 0
	for _, d := range scanApp(t).Diagnostics {
		var want string
		switch path.Dir(d.File) {
		case "app/api/handlers", "app/api/handlers/more":
			want = "bridge.Handle"
		case "app/api/streams", "app/api/streams/chunks":
			want = "bridge.Stream"
		case "app/api/files", "app/api/files/more":
			want = "bridge.File"
		default:
			continue
		}
		for _, got := range names.FindAllString(d.Message+" "+d.Hint, -1) {
			seen++
			if got != want && !(got == all && strings.Contains(d.Message, "exactly one call")) {
				t.Errorf("%s:%d names %s, want %s: %s %s", d.File, d.Line, got, want, d.Message, d.Hint)
			}
		}
	}
	if seen < 16 {
		t.Errorf("only %d names found", seen)
	}
}

func TestRequests(t *testing.T) {
	t.Parallel()
	for name, want := range map[string]string{
		"list": "query path: id: string; rest: string[] query: page?: int32; limit?: int32; from?: string; " +
			`kinds: "a"|"b"[]; kind: app/api/input/[id]/[...rest].Kind; exact?: string<time> form:  body: -`,
		"create": "form path: id: string; rest: string[] query:  form: title: string; numbers?: int32[] body: -",
		"update": "none path: id: string; rest: string[] query:  form:  body: body?: {title: string}|null",
	} {
		route := operation(t, name)
		request := route.Go.Request.(*RequestType)
		join := func(fields []Field) string {
			var parts []string
			for _, f := range fields {
				if f.Response != nil {
					t.Errorf("%s: the input field %s has a response", name, f.Name)
				}
				parts = append(parts, tsField(f, false))
			}
			return strings.Join(parts, "; ")
		}
		body := "-"
		if request.Body != nil {
			body = join([]Field{*request.Body})
		}
		got := fmt.Sprintf("%s path: %s query: %s form: %s body: %s",
			route.Input, join(request.Path), join(request.Query), join(request.Form), body)
		if got != want {
			t.Errorf("%s:\ngot  %s\nwant %s", name, got, want)
		}
		if route.Body != (request.Body != nil) {
			t.Errorf("%s: body is %v", name, route.Body)
		}
	}
}

func TestErrors(t *testing.T) {
	t.Parallel()
	want := map[string][]string{
		"GET": {
			"LOCAL 422 (internal/domain.LimitData|null) app/api/errors/[id]/route.go",
			"PRODUCT_LIMIT 409 internal/domain.LimitData internal/domain/domain.go",
			"OTHER 423 string[] app/api/errors/[id]/route.go",
		},
		"POST": {
			"PRODUCT_LIMIT 409 internal/domain.LimitData internal/domain/domain.go",
			"GONE 410 empty internal/domain/domain.go",
		},
		"PUT":    {"GONE 410 empty internal/domain/domain.go"},
		"PATCH":  nil,
		"DELETE": nil,
	}
	got := map[string][]string{}
	for _, route := range scanApp(t).Routes {
		if route.Path != "/api/errors/[id]" {
			continue
		}
		got[route.Method] = nil
		for _, e := range route.Go.Errors {
			got[route.Method] = append(got[route.Method], fmt.Sprintf("%s %d %s %s", e.Code, e.Status, ts(e.Data, true), e.Source.File))
		}
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %v\nwant %v", got, want)
	}
}

func TestOperations(t *testing.T) {
	t.Parallel()
	var got []string
	for _, route := range scanApp(t).Routes {
		if strings.HasPrefix(route.Path, "/api/source") || strings.HasPrefix(route.Path, "/api/handlers") ||
			route.Path == "/api/plain" || strings.HasPrefix(route.Path, "/api/_") {
			got = append(got, fmt.Sprintf("%s %s %s.%s", route.Method, route.Path, strings.Join(route.Namespace, "."), route.Name))
		}
	}
	want := []string{
		"GET /api/_my-folder _myFolder.ping",
		"PATCH /api/handlers handlers.generic",
		"GET /api/source/param-values/[...slug] source.paramValues.show",
	}
	if !slices.Equal(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
}

func TestWatch(t *testing.T) {
	t.Parallel()
	want := []string{"../shared/money", "../shared/rules", "internal/auth", "internal/broken", "internal/codes", "internal/domain", "internal/handlers", "internal/notes", "other/internal/hidden"}
	if got := scanApp(t).Watch; !slices.Equal(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
}

func TestDeterministicOutput(t *testing.T) {
	t.Parallel()
	root := filepath.Join(fixtures, "go")
	files := routeFiles(t, root)
	first := runJSON(t, root, files)
	slices.Reverse(files)
	if second := runJSON(t, root, append(files, files[0])); !bytes.Equal(first, second) {
		t.Error("the output depends on the order of the files")
	}
}

func TestProjectWithoutSDK(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	dir := filepath.Join(root, "app", "api", "[id]")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	source := "package route\n\nimport bridge \"" + sdkPath + "\"\n\nvar _ = bridge.Handle\n"
	if err := os.WriteFile(filepath.Join(dir, "route.go"), []byte(source), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, module := range []string{"", "module example.com/x\n\ngo 1.26.0\n", "not a go.mod\n"} {
		if module != "" {
			if err := os.WriteFile(filepath.Join(root, "go.mod"), []byte(module), 0o644); err != nil {
				t.Fatal(err)
			}
		}
		result, err := scan(root, []string{"app/api/[id]/route.go"})
		if err != nil {
			t.Fatal(err)
		}
		if len(result.Diagnostics) != 1 || result.Diagnostics[0].Code != "invalid-source" || result.Diagnostics[0].File != "app/api/[id]/route.go" {
			t.Errorf("%q: got %+v", module, result.Diagnostics)
		}
	}
}

// uncalled returns the hints for methods that are never called, by request type.
func uncalled(result *ScanResult, dir string) map[string][]string {
	hints := map[string][]string{}
	name := regexp.MustCompile(`func \(r (\w+)`)
	for _, d := range result.Diagnostics {
		if d.Code == "uncalled-validate-method" && strings.HasPrefix(d.File, dir) {
			_, code, _ := strings.Cut(d.Hint, ": ")
			request := name.FindStringSubmatch(code)[1]
			hints[request] = append(hints[request], strings.TrimPrefix(code, "func (r "+request))
		}
	}
	return hints
}

func TestUncalledValidate(t *testing.T) {
	t.Parallel()
	const dir = "app/api/validate-methods/"
	want := map[string][]string{
		"BodyReq": {") Validate() error { return r.Body.Validate() }"},
		"NestedReq": {") Validate() error { if r.Body != nil { if r.Body.Group.Rows != nil { for _, item := range *r.Body.Group.Rows " +
			"{ for _, item := range item { for _, item := range item { if item != nil { if err := item.Validate(); err != nil { return err } } } } } } }; return nil }"},
		"TreeReq":     {") Validate() error { return r.Body.Validate() }"},
		"QueryReq":    {") Validate() error { for _, item := range r.Kinds { if err := item.Validate(); err != nil { return err } }; return nil }"},
		"ForeignReq":  {") Validate() error { if r.Body.Range.Range != nil { if *r.Body.Range.Range != nil { if err := (*r.Body.Range.Range).Validate(); err != nil { return err } } }; return nil }"},
		"PromotedReq": {") Validate() error { return r.Body.Range.Validate() }"},
		"GenericReq":  {"[T, U]) Validate() error. For a value of a type parameter, add the method to its constraint."},
		"Request": {
			") Validate() error { for _, item := range r.Body.Items { if err := item.Validate(); err != nil { return err } }; return nil }",
			") Validate() error { return r.Body.Validate() }",
		},
		"ManyReq": {
			") Validate() error { return r.Text.Validate() }",
			") Validate() error { if r.Code != nil { if err := r.Code.Validate(); err != nil { return err } }; return nil }",
		},
		"OrderReq": {
			") Validate() error { return r.Body.Both.A.Validate() }",
			") Validate() error { return r.Body.Both.B.Validate() }",
			") Validate() error { for _, item := range r.Body.Order.Items { if err := item.Validate(); err != nil { return err } }; return nil }",
			") Validate() error { return r.Body.Order.Validate() }",
			") Validate() error { if r.Body.Code != nil { if err := (*r.Body.Code).Validate(); err != nil { return err } }; return nil }",
		},
	}
	got := uncalled(scanApp(t), dir)
	maps.Copy(got, uncalled(scanApp(t), "../shared/rules/"))
	for request := range want {
		if !slices.Equal(got[request], want[request]) {
			t.Errorf("%s:\ngot  %q\nwant %q", request, got[request], want[request])
		}
	}
	if len(got) != len(want) {
		t.Errorf("got %d requests, want %d", len(got), len(want))
	}
	for _, d := range scanApp(t).Diagnostics {
		if d.File == dir+"route.go" && strings.Contains(d.Hint, "BodyReq") {
			if want := "next-bridge does not call the method Validate of Checked. It only calls the one of the request type BodyReq."; d.Message != want {
				t.Errorf("got %q, want %q", d.Message, want)
			}
		}
	}
}

// TestUncalledHints adds the code of the hints to the app, which has to compile and end the warnings.
func TestUncalledHints(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	if err := os.CopyFS(root, os.DirFS("testdata")); err != nil {
		t.Fatal(err)
	}
	const file = "app/api/validate-methods/route.go"
	name := filepath.Join(root, "app", filepath.FromSlash(file))
	source, err := os.ReadFile(name)
	if err != nil {
		t.Fatal(err)
	}
	for request, hints := range uncalled(scanApp(t), file) {
		if len(hints) != 1 {
			t.Fatalf("got %d hints for %s, want 1", len(hints), request)
		}
		source = append(source, "\nfunc (r "+request+hints[0]+"\n"...)
	}
	if err := os.WriteFile(name, source, 0o644); err != nil {
		t.Fatal(err)
	}
	result, err := scan(filepath.Join(root, "app"), []string{file})
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Diagnostics) > 0 || len(result.Routes) != 5 {
		t.Errorf("got %d routes and %+v", len(result.Routes), result.Diagnostics)
	}
}

func TestUnknownRules(t *testing.T) {
	t.Parallel()
	for tag, want := range map[string][]string{
		"-": nil, "": nil, "omitempty,min=3": nil, "country_code": nil, "iscolor|eu_country_code": nil,
		"dive,keys,eq=1|eq=2,endkeys,required": nil, "dive,dive,oneof='a b' c": nil,
		"required,": {""}, "Min=1": {"Min"}, "omitempty=1": {"omitempty"}, "dive|min=1": {"dive"},
		"min=1,endkeys": nil, "endkeys,min=1": {"endkeys"}, "min=1,keys": {"keys"}, "a|b": {"a", "b"},
	} {
		if got := unknownRules(tag); !slices.Equal(got, want) {
			t.Errorf("%q: got %q, want %q", tag, got, want)
		}
	}
	if len(slices.Collect(maps.Keys(knownRules))) < 170 {
		t.Errorf("only %d known rules", len(knownRules))
	}
}

// descriptions returns the comments of fields as "name: comment", also those of anonymous structs.
func descriptions(fields []Field) []string {
	var found []string
	for _, f := range fields {
		if f.Description != "" {
			found = append(found, f.Name+": "+f.Description)
		}
		if f.Type.Kind == "struct" {
			found = append(found, descriptions(f.Type.Fields)...)
		}
	}
	return found
}

func TestComments(t *testing.T) {
	t.Parallel()
	check := func(subject string, got []string, want ...string) {
		t.Helper()
		if !slices.Equal(got, want) {
			t.Errorf("%s: got %q, want %q", subject, got, want)
		}
	}
	route := operation(t, "comment")
	request := route.Go.Request.(*RequestType)
	check("handler", []string{route.Description}, "comment saves a note.")
	check("query", descriptions(request.Query),
		"page: Page starts at 1.", "q: Q is the text to look for.", "sort: Sort has a block comment.")
	check("body", descriptions([]Field{*request.Body}),
		"body: Body is what to save.",
		"title: Title is shown in lists.\n\nIt has two paragraphs.",
		"First: First and Second share a comment.", "Second: First and Second share a comment.",
		"mixed: Mixed has directives.",
		"notes: Notes are in another package.",
	)
	note := []string{
		"createdBy: CreatedBy is promoted.", "value: Value is generic.", "inner: Inner is anonymous.",
		"deep: Deep is in an anonymous struct.", "named: Named is embedded under a name.",
	}
	const id = "example.com/app/internal/notes.Note"
	check("generic", descriptions(scanApp(t).Types[id+"[string]"].Type.Fields), note...)
	check("another instance", descriptions(scanApp(t).Types[id+"[int32]"].Type.Fields), note...)
	check("local module", descriptions(scanApp(t).Types["example.com/shared/money.Price"].Type.Fields), "currency: Currency is an ISO 4217 code.")

	bare := operation(t, "bare")
	check("without comments", append(descriptions(bare.Go.Response.Fields), bare.Description), "")
}
