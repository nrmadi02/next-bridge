package route

import (
	"context"
	"net/http"

	"example.com/docs/internal/auth"
	"example.com/docs/internal/notes"
	bridge "github.com/nrmadi02/next-bridge/go"
)

// #region list
type ListReq struct {
	Search string `query:"search,omitempty" validate:"max=100"`
}

type ListRes struct {
	Items []notes.Note `json:"items"`
}

func list(ctx context.Context, req ListReq) (ListRes, error) {
	user, err := auth.RequireUser(ctx)
	if err != nil {
		return ListRes{}, err
	}
	return ListRes{Items: notes.List(user.Name, req.Search)}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(list, bridge.Before(auth.RequireUser))(w, r)
}

// #endregion

type CreateReq struct {
	Body struct {
		Text string `json:"text" validate:"min=1,max=200"`
	}
}

func create(ctx context.Context, req CreateReq) (notes.Note, error) {
	user, err := auth.KeepSession(ctx)
	if err != nil {
		return notes.Note{}, err
	}
	return notes.Add(user.Name, req.Body.Text), nil
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(create, bridge.Before(auth.KeepSession))(w, r)
}
