package bridge

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestOrigin(t *testing.T) {
	t.Parallel()
	trusted := TrustedOrigins("https://admin.example.com", "http://localhost:4000")
	for _, c := range []struct {
		method, site, origin string
		opts                 []Option
		allowed              bool
	}{
		{"POST", "", "", nil, true},
		{"POST", "same-origin", "https://other.com", nil, true},
		{"POST", "none", "", nil, true},
		{"POST", "cross-site", "https://other.com", nil, false},
		{"POST", "same-site", "https://sub.example.com", nil, false},
		{"POST", "cross-site", "http://example.com", nil, false},
		{"PUT", "cross-site", "", nil, false},
		{"PATCH", "cross-site", "", nil, false},
		{"DELETE", "cross-site", "", nil, false},
		{"GET", "cross-site", "https://other.com", nil, true},
		{"HEAD", "cross-site", "https://other.com", nil, true},
		{"POST", "", "https://example.com", nil, true}, // same host
		{"POST", "", "https://example.com:8080", nil, false},
		{"POST", "", "https://other.com", nil, false},
		{"POST", "", "null", nil, false},
		{"POST", "cross-site", "https://admin.example.com", []Option{trusted}, true},
		{"POST", "", "http://localhost:4000", []Option{trusted}, true},
		{"POST", "cross-site", "https://other.com", []Option{trusted}, false},
		{"POST", "cross-site", "", []Option{trusted}, false},
		{"POST", "cross-site", "https://b.com", []Option{trusted, TrustedOrigins("https://b.com")}, true},
		// The option of one handler does not affect others.
		{"POST", "cross-site", "https://admin.example.com", nil, false},
	} {
		r := httptest.NewRequest(c.method, "http://example.com/", nil)
		if c.site != "" {
			r.Header.Set("Sec-Fetch-Site", c.site)
		}
		if c.origin != "" {
			r.Header.Set("Origin", c.origin)
		}
		if c.allowed {
			capture[Empty](t, r, c.opts...)
		} else {
			reject[Empty](t, r, c.opts...).is(t, 403, "CROSS_ORIGIN_REQUEST")
		}
	}
	for _, origin := range []string{"example.com", "https://example.com/", "*", ""} {
		reject[Empty](t, httptest.NewRequest("GET", "/", nil), TrustedOrigins(origin)).is(t, 500, "INTERNAL_SERVER_ERROR")
	}
}

func TestContentType(t *testing.T) {
	t.Parallel()
	for contentType, allowed := range map[string]bool{
		"application/json": true, "application/json; charset=utf-8": true, "Application/JSON ;x": true,
		"": false, "text/plain": false, "application/problem+json": false, "application/jsonp": false,
		"text/plain; application/json": false, "multipart/form-data; boundary=x": false,
	} {
		r := jsonRequest("POST", "/", `{"name":"a","quantity":1}`)
		r.Header.Set("Content-Type", contentType)
		if allowed {
			capture[withBody[item]](t, r)
		} else {
			reject[withBody[item]](t, r).is(t, 415, "UNSUPPORTED_MEDIA_TYPE")
		}
	}
	r := jsonRequest("POST", "/", `{"name":"a","quantity":1}`)
	r.Header.Del("Content-Type")
	reject[withBody[*item]](t, r).is(t, 415, "UNSUPPORTED_MEDIA_TYPE")
}

func TestBodySize(t *testing.T) {
	t.Parallel()
	text := func(size int) string { return `"` + strings.Repeat("a", size-2) + `"` }
	unknownLength := func(r *http.Request) *http.Request {
		r.ContentLength = -1
		return r
	}
	capture[withBody[string]](t, jsonRequest("POST", "/", text(1048576)))
	capture[withBody[string]](t, unknownLength(jsonRequest("POST", "/", text(1048576))))
	for _, r := range []*http.Request{jsonRequest("POST", "/", text(1048577)), unknownLength(jsonRequest("POST", "/", text(1048577)))} {
		reject[withBody[string]](t, r).is(t, 413, "PAYLOAD_TOO_LARGE")
	}
	capture[withBody[string]](t, jsonRequest("POST", "/", text(10)), MaxBodySize(10))
	capture[withBody[string]](t, jsonRequest("POST", "/", text(2<<20)), MaxBodySize(2<<20))
	reject[withBody[string]](t, jsonRequest("POST", "/", text(11)), MaxBodySize(10)).is(t, 413, "PAYLOAD_TOO_LARGE")
	reject[withBody[string]](t, jsonRequest("POST", "/", text(5)), MaxBodySize(0)).is(t, 500, "INTERNAL_SERVER_ERROR")
	// Without a field Body, the body does not matter.
	capture[Empty](t, httptest.NewRequest("DELETE", "/", strings.NewReader(text(100))), MaxBodySize(10))
}

func TestBodyReadError(t *testing.T) {
	t.Parallel()
	r := jsonRequest("POST", "/", "")
	r.Body, r.ContentLength = io.NopCloser(io.MultiReader(strings.NewReader("{"), failingReader{})), -1
	reject[withBody[item]](t, r).is(t, 400, "BAD_REQUEST")
}

type failingReader struct{}

func (failingReader) Read([]byte) (int, error) { return 0, errors.New("connection reset") }

type ordered struct {
	ID   int `query:"id" validate:"min=1"`
	Body struct {
		Name string `json:"name" validate:"min=1"`
	}
}

func (o ordered) Validate() error {
	if o.Body.Name == "invalid" {
		return errors.New("invalid")
	}
	return nil
}

// Each request has every later mistake as well, so only the order decides about the response.
func TestOrder(t *testing.T) {
	t.Parallel()
	request := func(target, body, contentType, site string) *http.Request {
		r := httptest.NewRequest("POST", target, strings.NewReader(body))
		r.Header.Set("Content-Type", contentType)
		r.Header.Set("Sec-Fetch-Site", site)
		return r
	}
	limit := MaxBodySize(20)
	long := "{" + strings.Repeat("x", 30)
	reject[ordered](t, request("/", long, "text/plain", "cross-site"), limit).is(t, 403, "CROSS_ORIGIN_REQUEST")
	reject[ordered](t, request("/", long, "text/plain", "same-origin"), limit).is(t, 413, "PAYLOAD_TOO_LARGE")
	reject[ordered](t, request("/", "{x", "text/plain", "same-origin"), limit).is(t, 415, "UNSUPPORTED_MEDIA_TYPE")
	reject[ordered](t, request("/", "{x", "application/json", "same-origin"), limit).is(t, 400, "BAD_REQUEST")
	reject[ordered](t, request("/?id=0", `{"name":1}`, "application/json", "same-origin"), limit).paths(t, "body.name")
	reject[ordered](t, request("/?id=0", `{"name":"invalid"}`, "application/json", "same-origin"), limit).paths(t, "id")
	reject[ordered](t, request("/?id=1", `{"name":"invalid"}`, "application/json", "same-origin"), limit).paths(t, "")
	capture[ordered](t, request("/?id=1", `{"name":"ok"}`, "application/json", "same-origin"), limit)
}

// A proxy such as Next keeps the connection open, so an unread rest of the body would block the next
// request on it.
func TestBodyIsReadToTheEnd(t *testing.T) {
	t.Parallel()
	const size = 3 << 20
	noBody := Handle(func(context.Context, Empty) (Empty, error) { return Empty{}, nil })
	withText := Handle(func(context.Context, withBody[string]) (Empty, error) { return Empty{}, nil })
	for name, test := range map[string]struct {
		handler http.HandlerFunc
		site    string
		length  int64
		want    int
	}{
		"too large":                 {withText, "same-origin", size, 413},
		"too large, unknown length": {withText, "same-origin", -1, 413},
		"cross-origin":              {withText, "cross-site", size, 403},
		"no field Body":             {noBody, "same-origin", size, 204},
	} {
		body := strings.NewReader(strings.Repeat("a", size))
		r := jsonRequest("POST", "/", "")
		r.Body, r.ContentLength = io.NopCloser(body), test.length
		r.Header.Set("Sec-Fetch-Site", test.site)
		w := httptest.NewRecorder()
		test.handler(w, r)
		if w.Code != test.want || body.Len() != 0 {
			t.Errorf("%s: status %d with %d bytes left, want %d with 0", name, w.Code, body.Len(), test.want)
		}
	}
}

// Over a real connection, the response arrives and the connection stays usable.
func TestLargeBodyOverHTTP(t *testing.T) {
	t.Parallel()
	server := httptest.NewServer(Handle(func(_ context.Context, req withBody[string]) (int, error) { return len(req.Body), nil }))
	defer server.Close()
	for size, want := range map[int]int{1000: 200, 1 << 20: 413, 8 << 20: 413} {
		body := `"` + strings.Repeat("a", size) + `"`
		for _, reader := range []io.Reader{strings.NewReader(body), io.MultiReader(strings.NewReader(body))} {
			res, err := http.Post(server.URL, "application/json", reader)
			if err != nil {
				t.Fatal(err)
			}
			_ = res.Body.Close()
			equal(t, res.StatusCode, want)
			equal(t, res.Close, false)
		}
	}
}
