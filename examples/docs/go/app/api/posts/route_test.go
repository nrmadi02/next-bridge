package route

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func send(body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("POST", "/api/posts", strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	POST(w, r)
	return w
}

func TestCreate(t *testing.T) {
	w := send(`{"title":"Hello","status":"draft","tags":[]}`)
	if w.Code != http.StatusCreated {
		t.Fatalf("status %d: %s", w.Code, w.Body)
	}
	var post Created
	if err := json.Unmarshal(w.Body.Bytes(), &post); err != nil {
		t.Fatal(err)
	}
	if post.Title != "Hello" || post.Status != StatusDraft {
		t.Errorf("got %+v", post)
	}
}

func TestCreateWithUnknownStatus(t *testing.T) {
	w := send(`{"title":"Hello","status":"deleted","tags":[]}`)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), `"path":"body.status"`) {
		t.Errorf("status %d: %s", w.Code, w.Body)
	}
}
