package bridge

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

const mb = 1 << 20

// rawPart is one part of a form. The disposition is what follows "form-data".
type rawPart struct{ disposition, contentType, content string }

func text(name, value string) rawPart {
	return rawPart{disposition: `; name="` + name + `"`, content: value}
}

func file(name, filename, content string) rawPart {
	return rawPart{`; name="` + name + `"; filename="` + filename + `"`, "application/octet-stream", content}
}

// formBody writes a form as browsers do.
func formBody(parts ...rawPart) string {
	var b strings.Builder
	for _, p := range parts {
		b.WriteString("--XX\r\nContent-Disposition: form-data" + p.disposition + "\r\n")
		if p.contentType != "" {
			b.WriteString("Content-Type: " + p.contentType + "\r\n")
		}
		b.WriteString("\r\n" + p.content + "\r\n")
	}
	return b.String() + "--XX--\r\n"
}

func formRequestOf(target, body string) *http.Request {
	r := httptest.NewRequest("POST", target, strings.NewReader(body))
	r.Header.Set("Content-Type", "multipart/form-data; boundary=XX")
	return r
}

func formRequest(parts ...rawPart) *http.Request { return formRequestOf("/", formBody(parts...)) }

// tempFiles sets an empty directory for temporary files and returns a function that counts them.
// The test must not be parallel.
func tempFiles(t *testing.T) func() int {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("TMPDIR", dir)
	t.Setenv("TMP", dir)
	return func() int { return len(must(os.ReadDir(dir))) }
}

func contentOf(t *testing.T, u *Upload) string {
	t.Helper()
	f, err := u.Open()
	if err != nil {
		t.Fatal(err)
	}
	data, err := io.ReadAll(f)
	if err := errors.Join(err, f.Close()); err != nil {
		t.Fatal(err)
	}
	return string(data)
}

type single struct {
	File *Upload `form:"file"`
}

func TestUpload(t *testing.T) {
	count := tempFiles(t)
	large, larger := strings.Repeat("a", mb+1), strings.Repeat("b", 2*mb)
	type req struct {
		Avatar *Upload   `form:"avatar"`
		Files  []*Upload `form:"files"`
		Title  string    `form:"title"`
	}
	serve(Handle(func(_ context.Context, req req) (Empty, error) {
		equal(t, req.Title, "x\r\ny")
		equal(t, []any{req.Avatar.Filename, req.Avatar.ContentType, req.Avatar.Size}, []any{"a.png", "image/png", int64(3)})
		equal(t, contentOf(t, req.Avatar), "png")
		equal(t, len(req.Files), 4)
		for i, want := range []string{"small", large, "", larger} {
			equal(t, req.Files[i].Size, int64(len(want)))
			// Twice, because each Open starts at the beginning.
			for range 2 {
				if contentOf(t, req.Files[i]) != want {
					t.Errorf("file %d has other content", i)
				}
			}
		}
		f := must(req.Files[3].Open())
		must(f.Seek(-2, io.SeekEnd))
		equal(t, string(must(io.ReadAll(f))), "bb")
		equal(t, count(), 1)
		return Empty{}, nil
	}), formRequest(
		file("files", "1", "small"), text("title", "x\r\ny"), file("files", "2", large),
		rawPart{`; name="avatar"; filename="a.png"`, "image/png", "png"}, file("files", "3", ""), file("files", "4", larger),
	))
	equal(t, count(), 0)
}

func TestSmallUploadsStayInMemory(t *testing.T) {
	count := tempFiles(t)
	serve(Handle(func(context.Context, single) (Empty, error) {
		equal(t, count(), 0)
		return Empty{}, nil
	}), formRequest(file("file", "a", strings.Repeat("a", mb)), file("unknown", "b", strings.Repeat("a", 3*mb))))
}

func TestUploadAfterHandler(t *testing.T) {
	for _, size := range []int{1, 2 * mb} {
		got := capture[single](t, formRequest(file("file", "a", strings.Repeat("a", size))))
		if _, err := got.File.Open(); err == nil {
			t.Error("the upload can still be opened")
		}
	}
	if _, err := new(Upload).Open(); err == nil {
		t.Error("an upload without content can be opened")
	}
}

func TestTempFilesAreRemoved(t *testing.T) {
	count := tempFiles(t)
	large := file("file", "a", strings.Repeat("a", 2*mb))
	type req struct {
		File *Upload `form:"file"`
		N    int     `form:"n" validate:"min=1"`
	}
	valid := formBody(large, text("n", "1"))
	for name, c := range map[string]struct {
		body   string
		end    func() error // nil if the handler is not reached
		status int
	}{
		"success":   {valid, func() error { return nil }, 200},
		"error":     {valid, func() error { return NotFound("") }, 404},
		"panic":     {valid, func() error { panic("x") }, 500},
		"binding":   {formBody(large), nil, 400},
		"tag":       {formBody(large, text("n", "0")), nil, 400},
		"truncated": {valid[:len(valid)-80], nil, 400},
		"in a file": {valid[:mb*3/2], nil, 400},
		"too large": {formBody(large, file("other", "b", strings.Repeat("b", 9*mb))), nil, 413},
	} {
		for kind, h := range map[string]http.Handler{
			"Handle": Handle(func(context.Context, req) (int, error) {
				equal(t, count(), 1)
				return 1, c.end()
			}),
			"Stream": Stream(func(context.Context, req, Emitter[int]) error {
				equal(t, count(), 1)
				return c.end()
			}),
			"File": File(func(context.Context, req) (FileResult, error) {
				equal(t, count(), 1)
				return FileResult{Body: strings.NewReader("")}, c.end()
			}),
		} {
			r := formRequestOf("/", c.body)
			r.ContentLength = -1
			if w := serve(h, r); w.Code != c.status {
				t.Errorf("%s, %s: status %d: %s", kind, name, w.Code, w.Body)
			}
			if n := count(); n != 0 {
				t.Errorf("%s, %s: %d temporary files left", kind, name, n)
			}
		}
	}

	done := make(chan struct{})
	go func() {
		defer close(done)
		serve(Handle(func(context.Context, req) (int, error) { runtime.Goexit(); return 0, nil }), formRequestOf("/", valid))
	}()
	<-done
	equal(t, count(), 0)
}

func TestTempFileFails(t *testing.T) {
	t.Setenv("TMPDIR", t.TempDir()+"/missing")
	t.Setenv("TMP", t.TempDir()+"/missing")
	reject[single](t, formRequest(file("file", "a", strings.Repeat("a", 2*mb)))).is(t, 500, "INTERNAL_SERVER_ERROR")
}

func TestFormFields(t *testing.T) {
	t.Parallel()
	type req struct {
		Name  string   `form:"name"`
		Age   int      `form:"age"`
		Note  *string  `form:"note"`
		Sort  string   `form:"sort,omitempty"`
		Tags  []string `form:"tags"`
		Nums  []int    `form:"nums,omitempty"`
		Query int      `path:"id"`
	}
	r := formRequest(text("name", "é\x00"), text("name", "second"), text("age", "7"), text("tags", "a"), text("tags", ""), text("other", "x"))
	r.SetPathValue("id", "3")
	equal(t, capture[req](t, r), req{Name: "é\x00", Age: 7, Tags: []string{"a", ""}, Query: 3})
	r = formRequest(text("name", ""), text("age", "1"))
	r.SetPathValue("id", "3")
	equal(t, capture[req](t, r), req{Age: 1, Tags: []string{}, Query: 3})
	reject[req](t, formRequest(text("age", "x"), text("nums", "1"), text("nums", "y"))).paths(t, "id", "name", "age", "nums.1")
}

func TestUploadIsRequired(t *testing.T) {
	t.Parallel()
	type Embedded struct {
		Inner *Upload `form:"inner"`
	}
	type req struct {
		*Embedded
		File  *Upload   `form:"file"`
		Files []*Upload `form:"files"`
		A     *Upload   `form:"a,omitempty"`
		B     *Upload   `form:"b,omitzero"`
		C     []*Upload `form:"c,omitempty"`
	}
	got := capture[req](t, formRequest(file("file", "x", "")))
	equal(t, got.File.Filename, "x")
	equal(t, got.Files, []*Upload{})
	got.File, got.Files = nil, nil
	equal(t, got, req{})
	reject[req](t, formRequest()).paths(t, "file")
	// This is what a browser sends for an empty input.
	reject[req](t, formRequest(file("file", "", ""), file("a", "", ""), file("files", "", ""))).paths(t, "file")
	equal(t, capture[single](t, formRequest(file("file", "", "x"))).File.Size, int64(1))
}

func TestTextAndFileAreNotMixed(t *testing.T) {
	t.Parallel()
	type req struct {
		File  *Upload   `form:"file"`
		Files []*Upload `form:"files"`
		Text  string    `form:"text"`
		Texts []string  `form:"texts"`
	}
	reject[req](t, formRequest(
		text("file", "x"), file("file", "x", "x"), file("files", "x", "x"), text("files", "x"),
		file("text", "x", "x"), text("texts", "x"), file("texts", "x", "x"),
	)).paths(t, "file", "files.1", "text", "texts.1")
	got := capture[req](t, formRequest(file("file", "1", ""), text("file", "x"), text("text", "a"), file("text", "x", "x")))
	equal(t, got.File.Filename, "1")
}

func TestEmptyForm(t *testing.T) {
	t.Parallel()
	type req struct {
		A *string `form:"a"`
	}
	r := httptest.NewRequest("POST", "/", nil)
	r.Header.Set("Content-Type", "text/plain")
	capture[req](t, r)
	r.Body = nil
	capture[req](t, r)
	capture[req](t, formRequest())
	reject[single](t, httptest.NewRequest("POST", "/", nil)).paths(t, "file")
}

func TestFormContentType(t *testing.T) {
	t.Parallel()
	for contentType, status := range map[string]int{
		`multipart/form-data; boundary=XX`: 204, `Multipart/Form-Data ;charset=utf-8; boundary="XX"`: 204,
		"": 415, "application/json": 415, "application/x-www-form-urlencoded": 415, "multipart/mixed; boundary=XX": 415,
		"multipart/form-data": 400, "multipart/form-data; boundary=": 400, "multipart/form-data; boundary": 400,
		"multipart/form-data; boundary=YY": 400,
	} {
		r := formRequest(file("file", "a", "a"))
		r.Header.Set("Content-Type", contentType)
		w := serve(Handle(func(context.Context, single) (Empty, error) { return Empty{}, nil }), r)
		if w.Code != status {
			t.Errorf("%q: status %d: %s", contentType, w.Code, w.Body)
		}
	}
}

func TestFormSize(t *testing.T) {
	t.Parallel()
	sized := func(size int) string {
		return formBody(file("file", "a", strings.Repeat("a", size-len(formBody(file("file", "a", ""))))))
	}
	request := func(body string, length int64) *http.Request {
		r := formRequestOf("/", body)
		r.ContentLength = length
		return r
	}
	for _, length := range []int64{-1, 1, 200} {
		capture[single](t, request(sized(200), length), MaxBodySize(200))
		reject[single](t, request(sized(201), length), MaxBodySize(200)).is(t, 413, "PAYLOAD_TOO_LARGE")
		// The size comes before every other mistake, as for JSON.
		reject[single](t, request(strings.Repeat("x", 201), length), MaxBodySize(200)).is(t, 413, "PAYLOAD_TOO_LARGE")
		reject[single](t, request(sized(200)+"x", length), MaxBodySize(200)).is(t, 413, "PAYLOAD_TOO_LARGE")
		r := request(sized(201), length)
		r.Header.Set("Content-Type", "text/plain")
		reject[single](t, r, MaxBodySize(200)).is(t, 413, "PAYLOAD_TOO_LARGE")
	}
	reject[single](t, request(sized(200), 201), MaxBodySize(200)).is(t, 413, "PAYLOAD_TOO_LARGE")
	capture[single](t, request(sized(10*mb), -1))
	reject[single](t, request(sized(10*mb+1), -1)).is(t, 413, "PAYLOAD_TOO_LARGE")
	capture[single](t, request(sized(12*mb), -1), MaxBodySize(12*mb))
	reject[withBody[string]](t, jsonRequest("POST", "/", `"`+strings.Repeat("a", mb)+`"`)).is(t, 413, "PAYLOAD_TOO_LARGE")
}

// Only files can be stored on disk, so the rest has a limit even if MaxBodySize is larger.
func TestFormMemory(t *testing.T) {
	t.Parallel()
	type req struct {
		Texts []string  `form:"texts"`
		Files []*Upload `form:"files"`
	}
	limit := MaxBodySize(100 * mb)
	half := strings.Repeat("a", 5*mb)
	reject[req](t, formRequest(text("texts", half), text("texts", half), text("texts", half)), limit).is(t, 413, "PAYLOAD_TOO_LARGE")
	reject[req](t, formRequest(file("files", half, ""), file("files", half, ""), file("files", half, "")), limit).is(t, 413, "PAYLOAD_TOO_LARGE")
	capture[req](t, formRequest(text("other", half), text("other", half), text("other", half)), limit)
	parts := make([]rawPart, 1001)
	for i := range parts {
		parts[i] = text("texts", "")
	}
	capture[req](t, formRequest(parts[:1000]...))
	reject[req](t, formRequest(parts...)).is(t, 413, "PAYLOAD_TOO_LARGE")
	headers := rawPart{`; name="texts"` + strings.Repeat("\r\nX: y", 10001), "", ""}
	reject[req](t, formRequest(headers)).is(t, 413, "PAYLOAD_TOO_LARGE")
}

// Wherever the body ends too early, the request fails.
func TestTruncatedForm(t *testing.T) {
	t.Parallel()
	type req struct {
		A *string `form:"a"`
		B *Upload `form:"b,omitempty"`
	}
	body := formBody(text("a", "1"), file("b", "b.txt", "content"))
	end := len(body) - len("\r\n") // the last line break is not needed
	for i := 1; i < end; i++ {
		p := reject[req](t, formRequestOf("/", body[:i]))
		p.is(t, 400, "BAD_REQUEST")
		if !strings.Contains(p.Message, "experimental.proxyClientMaxBodySize") {
			t.Fatalf("message %q", p.Message)
		}
	}
	capture[req](t, formRequestOf("/", body[:end]))
}

func TestInvalidForm(t *testing.T) {
	t.Parallel()
	for _, disposition := range []string{
		"", "; name", `; name="file`, `; name="file"x`, `; filename="a"`, `; name="file"; filename="a"b"`,
		`; name="file"; filename*=UTF-8''a.txt`, `; name="file"; filename="a.txt"; FileName*=UTF-8''a.txt`,
	} {
		r := formRequest(rawPart{disposition, "", "x"})
		reject[single](t, r).is(t, 400, "BAD_REQUEST")
	}
	reject[single](t, formRequestOf("/", "--XX\r\n\r\nx\r\n--XX--\r\n")).is(t, 400, "BAD_REQUEST")
	reject[single](t, formRequestOf("/", "--XX\r\nContent-Disposition: attachment; name=\"file\"\r\n\r\nx\r\n--XX--\r\n")).is(t, 400, "BAD_REQUEST")
}

// Some errors quote the input, and quoting can make it several times as long.
func TestLongInputIsNotRepeated(t *testing.T) {
	t.Parallel()
	type form struct {
		At time.Time `form:"at"`
	}
	type body struct {
		Body struct {
			At   time.Time  `json:"at"`
			Addr netip.Addr `json:"addr"`
		}
	}
	long := strings.Repeat("\u00e9\x01", 50_000)
	quoted := string(must(json.Marshal(long)))
	for name, p := range map[string]problem{
		"form value":          reject[form](t, formRequest(text("at", long))),
		"part header":         reject[form](t, formRequestOf("/", "--XX\r\n"+strings.Repeat("a", 50_000)+"\r\n\r\nx\r\n--XX--\r\n")),
		"body, UnmarshalJSON": reject[body](t, jsonRequest("POST", "/", `{"at":`+quoted+`,"addr":"::1"}`)),
		"body, UnmarshalText": reject[body](t, jsonRequest("POST", "/", `{"at":"2026-01-01T00:00:00Z","addr":`+quoted+`}`)),
	} {
		if p.Status != 400 || len(p.Message)+len(p.Data) > 2_000 {
			t.Errorf("%s: status %d with %d bytes", name, p.Status, len(p.Message)+len(p.Data))
		}
		if !utf8.Valid(p.Data) || strings.Contains(string(p.Data), "\uFFFD") {
			t.Errorf("%s: a character was cut in two: %s", name, p.Data)
		}
	}
}

func TestFormNames(t *testing.T) {
	t.Parallel()
	for sent, want := range map[string]string{
		"a.txt":                   "a.txt",
		"r é 日本.txt":              "r é 日本.txt",
		`a\(b.txt`:                `a\(b.txt`,
		`C:\dir\a.txt`:            `C:\dir\a.txt`,
		`a\`:                      `a\`,
		"a%22b%0D%0Ac%0d%0a%.txt": "a\"b\r\nc\r\n%.txt",
		"%41;=.txt":               "%41;=.txt",
		"dir/sub/a.txt":           "a.txt",
		"../../etc/passwd":        "passwd",
		"dir/":                    "",
		"..":                      "..",
		"a\xffb":                  "a\uFFFDb",
	} {
		got := capture[single](t, formRequest(file("file", sent, "x")))
		equal(t, got.File.Filename, want)
	}
	type req struct {
		A string  `form:"a\"b"`
		B *Upload `form:"b"`
	}
	got := capture[req](t, formRequest(text("", "x"), text("a%22b", "x"), rawPart{` ;NAME=b ; FileName=c.txt`, "", "x"}))
	equal(t, got.A, "x")
	equal(t, got.B.Filename, "c.txt")
	equal(t, got.B.ContentType, "")
}

func TestValidateUploads(t *testing.T) {
	t.Parallel()
	type req struct {
		File  *Upload   `form:"file" validate:"required"`
		Files []*Upload `form:"files" validate:"min=1,max=2,dive,required"`
		Len   []*Upload `form:"len,omitempty" validate:"omitempty,len=2"`
		Name  string    `form:"name" validate:"min=2"`
		Q     int       `path:"q" validate:"min=2"`
	}
	request := func(q string, parts ...rawPart) *http.Request {
		r := formRequest(append(parts, file("file", "a", ""))...)
		r.SetPathValue("q", q)
		return r
	}
	f := file("files", "a", "a")
	capture[req](t, request("2", text("name", "ab"), f))
	reject[req](t, request("1", text("name", "a"))).paths(t, "q", "files", "name")
	reject[req](t, request("2", text("name", "ab"), f, f, f, file("len", "a", "a"))).paths(t, "files", "len")
}

func TestUnsupportedFormFields(t *testing.T) {
	t.Parallel()
	type value struct {
		F Upload `form:"file"`
	}
	type query struct {
		F *Upload `query:"file"`
	}
	type both struct {
		F    *Upload `form:"file"`
		Body struct{}
	}
	request := func() *http.Request {
		r := formRequest(file("file", "a", "a"))
		r.URL.RawQuery = "file=x"
		return r
	}
	reject[value](t, request()).is(t, 500, "INTERNAL_SERVER_ERROR")
	reject[query](t, request()).is(t, 500, "INTERNAL_SERVER_ERROR")
	reject[both](t, request()).is(t, 500, "INTERNAL_SERVER_ERROR")
}

// The rest of a rejected form is read, so that the connection stays usable.
func TestFormOverHTTP(t *testing.T) {
	count := tempFiles(t)
	server := httptest.NewServer(Handle(func(_ context.Context, req single) (int64, error) { return req.File.Size, nil }))
	defer server.Close()
	for size, status := range map[int]int{10: 200, 3 * mb: 200, 20 * mb: 413} {
		for _, chunked := range []bool{false, true} {
			var body io.Reader = strings.NewReader(formBody(file("file", "a", strings.Repeat("a", size))))
			if chunked {
				body = io.MultiReader(body)
			}
			res, err := http.Post(server.URL, "multipart/form-data; boundary=XX", body)
			if err != nil {
				t.Fatal(err)
			}
			got, _ := io.ReadAll(res.Body)
			_ = res.Body.Close()
			equal(t, []any{res.StatusCode, res.Close, count()}, []any{status, false, 0})
			if status == 200 {
				equal(t, string(got), strconv.Itoa(size))
			}
		}
	}
}

func TestFormBodyFails(t *testing.T) {
	count := tempFiles(t)
	r := formRequest()
	body := formBody(file("file", "a", strings.Repeat("a", 2*mb)))
	for _, n := range []int{0, 10, len(body) / 2} {
		r.Body, r.ContentLength = io.NopCloser(io.MultiReader(strings.NewReader(body[:n]), failingReader{})), -1
		reject[single](t, r).is(t, 400, "BAD_REQUEST")
		equal(t, count(), 0)
	}
}

func FuzzForm(f *testing.F) {
	f.Add([]byte(formBody(text("a", "1"), file("file", "b", "c"))))
	f.Add([]byte("--XX\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\\\"\"\r\n\r\n"))
	f.Fuzz(func(t *testing.T, body []byte) {
		r := httptest.NewRequest("POST", "/", bytes.NewReader(body))
		r.Header.Set("Content-Type", "multipart/form-data; boundary=XX")
		w := serve(Handle(func(context.Context, single) (Empty, error) { return Empty{}, nil }), r)
		if w.Code != 204 && w.Code != 400 && w.Code != 413 {
			t.Error(fmt.Sprint(w.Code, w.Body))
		}
	})
}
