package route

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"example.com/docs/internal/auth"
	"example.com/docs/internal/notes"
)

func send(id, session string) int {
	r := httptest.NewRequest("DELETE", "/api/notes/"+id, nil)
	r.SetPathValue("id", id) // Next.js does this in the app
	if session != "" {
		r.AddCookie(&http.Cookie{Name: "session", Value: session})
	}
	w := httptest.NewRecorder()
	DELETE(w, r)
	return w.Code
}

func TestRemove(t *testing.T) {
	note := notes.Add("ann", "Hello")
	if status := send(note.ID, ""); status != http.StatusUnauthorized {
		t.Errorf("without a session: %d", status)
	}

	session, err := auth.NewSession(t.Context(), auth.User{Name: "ann", Role: "member"})
	if err != nil {
		t.Fatal(err)
	}
	if status := send(note.ID, session); status != http.StatusNoContent {
		t.Errorf("as the owner: %d", status)
	}
}
