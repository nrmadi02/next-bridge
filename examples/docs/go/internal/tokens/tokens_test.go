package tokens

import (
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"example.com/docs/internal/auth"
)

func start(t *testing.T) Tokens {
	tokens, err := Start(t.Context(), auth.User{Name: "ann", Role: "member"})
	if err != nil {
		t.Fatal(err)
	}
	return tokens
}

func renew(t *testing.T, refresh string) (Tokens, bool) {
	t.Helper()
	tokens, ok, err := Renew(t.Context(), refresh)
	if err != nil {
		t.Fatal(err)
	}
	return tokens, ok
}

func works(t *testing.T, access string) bool {
	t.Helper()
	user, ok, err := FindUser(t.Context(), access)
	if err != nil || ok != (user.Name == "ann") {
		t.Fatal(user, ok, err)
	}
	return ok
}

func TestLifetimes(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		first := start(t)
		time.Sleep(accessLifetime - time.Second)
		if !works(t, first.Access) {
			t.Error("the access token ended too early")
		}
		time.Sleep(time.Second)
		if works(t, first.Access) {
			t.Error("the access token did not end")
		}
		// A refresh does not make the login longer.
		time.Sleep(loginLifetime - accessLifetime - time.Minute)
		second, ok := renew(t, first.Refresh)
		if !ok || !works(t, second.Access) || second.LoginLifetime != time.Minute {
			t.Error("the refresh token ended too early", ok, second.LoginLifetime)
		}
		time.Sleep(time.Minute)
		if _, ok := renew(t, second.Refresh); ok || works(t, second.Access) {
			t.Error("the login did not end")
		}
	})
}

func TestReuse(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		first, other := start(t), start(t)
		second, _ := renew(t, first.Refresh)
		time.Sleep(gracePeriod)
		third, ok := renew(t, first.Refresh)
		if !ok || !works(t, second.Access) || !works(t, third.Access) {
			t.Error("the old token did not work in the grace period")
		}
		time.Sleep(time.Second)
		if _, ok := renew(t, first.Refresh); ok {
			t.Error("the old token still works")
		}
		if _, ok := renew(t, third.Refresh); ok || works(t, second.Access) || works(t, third.Access) {
			t.Error("the login did not end")
		}
		if _, ok := renew(t, other.Refresh); !ok {
			t.Error("another login ended")
		}
	})
}

// Someone who copies a token and uses it in the grace period gets a token of the same age.
func TestReuseOfTheSameAge(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		first := start(t)
		mine, _ := renew(t, first.Refresh)
		stolen, _ := renew(t, first.Refresh)
		time.Sleep(time.Hour)
		next, ok := renew(t, mine.Refresh)
		if !ok {
			t.Fatal("the token did not work")
		}
		time.Sleep(time.Hour)
		if _, ok := renew(t, stolen.Refresh); ok {
			t.Error("both tokens work")
		}
		if _, ok := renew(t, next.Refresh); ok {
			t.Error("the login did not end")
		}
	})
}

func TestEnd(t *testing.T) {
	first, other := start(t), start(t)
	second, _ := renew(t, first.Refresh)
	// Also with a token that was replaced.
	if err := End(t.Context(), first.Refresh); err != nil {
		t.Fatal(err)
	}
	if _, ok := renew(t, second.Refresh); ok || works(t, first.Access) || works(t, second.Access) {
		t.Error("the login did not end")
	}
	if err := End(t.Context(), "unknown"); err != nil || !works(t, other.Access) {
		t.Error("another login ended")
	}
	if _, ok := renew(t, ""); ok {
		t.Error("an empty token works")
	}
}

func TestConcurrentRenewals(t *testing.T) {
	first := start(t)
	var group sync.WaitGroup
	for range 20 {
		group.Go(func() {
			if tokens, ok := renew(t, first.Refresh); !ok || !works(t, tokens.Access) {
				t.Error("a renewal failed")
			}
		})
	}
	group.Wait()
}
