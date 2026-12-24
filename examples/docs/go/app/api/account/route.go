package route

import (
	"context"
	"net/http"

	"example.com/docs/internal/tokens"
	bridge "github.com/nrmadi02/next-bridge/go"
)

type Account struct {
	User string `json:"user"`
	Note string `json:"note"`
}

func current(ctx context.Context, _ bridge.Empty) (Account, error) {
	user, err := tokens.RequireUser(ctx)
	return Account{User: user.Name}, err
}

type UpdateReq struct {
	Body struct {
		Note string `json:"note"`
	}
}

func update(ctx context.Context, req UpdateReq) (Account, error) {
	user, err := tokens.RequireUser(ctx)
	return Account{User: user.Name, Note: req.Body.Note}, err
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(current, bridge.Before(tokens.RequireUser))(w, r)
}

func PATCH(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(update, bridge.Before(tokens.RequireUser))(w, r)
}
