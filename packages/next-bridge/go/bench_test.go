package bridge

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-playground/validator/v10"
)

// The benchmarks compare Handle with a plain handler that does the same work, without the time for HTTP:
//
//	go test -run '^$' -bench . -benchmem

type benchBody struct {
	Title string   `json:"title" validate:"min=3,max=100"`
	Email string   `json:"email" validate:"email"`
	Count int32    `json:"count" validate:"min=1,max=1000"`
	Tags  []string `json:"tags" validate:"max=10,dive,min=1,max=20"`
}

type benchReq struct {
	ID   string `path:"id" validate:"max=20"`
	Body benchBody
}

type benchRes struct {
	ID    string   `json:"id"`
	Title string   `json:"title"`
	Email string   `json:"email"`
	Count int32    `json:"count"`
	Tags  []string `json:"tags"`
}

func benchResult(req benchReq) benchRes {
	return benchRes{ID: req.ID, Title: req.Body.Title, Email: req.Body.Email, Count: req.Body.Count, Tags: req.Body.Tags}
}

func BenchmarkPlain(b *testing.B) {
	check := validator.New(validator.WithRequiredStructEnabled())
	benchmark(b, func(w http.ResponseWriter, r *http.Request) {
		req := benchReq{ID: r.PathValue("id")}
		err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req.Body)
		if err != nil || check.Struct(req) != nil {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		body, err := json.Marshal(benchResult(req))
		if err != nil {
			http.Error(w, "internal error", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(body)
	})
}

func BenchmarkHandle(b *testing.B) {
	create := func(_ context.Context, req benchReq) (benchRes, error) { return benchResult(req), nil }
	benchmark(b, func(w http.ResponseWriter, r *http.Request) {
		Handle(create)(w, r) // for each request, as in a route.go
	})
}

func benchmark(b *testing.B, handler http.HandlerFunc) {
	b.ReportAllocs()
	for b.Loop() {
		r := httptest.NewRequest("POST", "/api/posts/42", strings.NewReader(`{"title":"A new post","email":"ann@example.com","count":42,"tags":["go","web","next"]}`))
		r.Header.Set("Content-Type", "application/json")
		r.SetPathValue("id", "42")
		w := httptest.NewRecorder()
		handler(w, r)
		if w.Code != http.StatusOK {
			b.Fatalf("status %d: %s", w.Code, w.Body)
		}
	}
}
