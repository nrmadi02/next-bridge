package route

import (
	"context"
	"net/http"

	"example.com/app/internal/domain"
	. "github.com/nrmadi02/next-bridge/go"
)

type Req struct {
	ID string `path:"id"`
}

func get(ctx context.Context, req Req) (Empty, error) { return Empty{}, nil }

var ErrLocal, errOther = DefineError[*domain.LimitData]("LOCAL", 422), DefineError[[]string]("OTHER", http.StatusLocked)

var errs = []DomainError{ErrLocal}

func GET(w http.ResponseWriter, r *http.Request) {
	Handle(get, MaxBodySize(10), WithErrors(ErrLocal, domain.ErrLimit), WithErrors(errOther, domain.ErrAlias))(w, r)
}

func POST(w http.ResponseWriter, r *http.Request) { Handle(get, domain.Common)(w, r) }

func PUT(w http.ResponseWriter, r *http.Request) {
	local := DefineError[Empty]("X", 409)
	Handle(get, WithErrors(
		domain.ErrGone,
		domain.ErrDynamic, // want unresolved-error
		domain.ErrLate,    // want unresolved-error
		local,             // want unresolved-error
		errs[0],           // want unresolved-error
		domain.ErrStatus,  // want invalid-handler
	))(w, r)
}

func PATCH(w http.ResponseWriter, r *http.Request) {
	Handle(get, WithErrors(errs...))(w, r) // want unresolved-error
}

func options() Option { return WithErrors(ErrLocal) }

func DELETE(w http.ResponseWriter, r *http.Request) {
	Handle(get, options())(w, r) // want unresolved-error
}
