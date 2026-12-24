package auth

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/synctest"
	"time"

	bridge "github.com/nrmadi02/next-bridge/go"
)

func TestKeepSession(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		id, err := NewSession(t.Context(), User{Name: "ann", Role: "member"})
		if err != nil {
			t.Fatal(err)
		}
		send := func(guard func(context.Context) (User, error)) *httptest.ResponseRecorder {
			r := httptest.NewRequest("GET", "/api/x", nil)
			r.AddCookie(&http.Cookie{Name: "session", Value: id})
			w := httptest.NewRecorder()
			bridge.Handle(func(context.Context, bridge.Empty) (bridge.Empty, error) { return bridge.Empty{}, nil }, bridge.Before(guard))(w, r)
			return w
		}

		time.Sleep(SessionLifetime - time.Hour)
		if w := send(KeepSession); w.Code != http.StatusNoContent || w.Result().Cookies()[0].MaxAge != int(SessionLifetime.Seconds()) {
			t.Errorf("%d %v", w.Code, w.Header())
		}
		time.Sleep(SessionLifetime - time.Hour)
		if w := send(RequireUser); w.Code != http.StatusNoContent || len(w.Result().Cookies()) != 0 {
			t.Errorf("%d %v", w.Code, w.Header())
		}
		time.Sleep(2 * time.Hour)
		if w := send(KeepSession); w.Code != http.StatusUnauthorized || len(w.Result().Cookies()) != 0 {
			t.Errorf("%d %v", w.Code, w.Header())
		}
	})
}
