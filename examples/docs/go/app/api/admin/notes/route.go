package route

import (
	"context"
	"net/http"

	"example.com/docs/internal/auth"
	"example.com/docs/internal/notes"
	bridge "github.com/nrmadi02/next-bridge/go"
)

// #region list
type ListRes struct {
	Items []notes.Note `json:"items"`
}

func listAll(ctx context.Context, _ bridge.Empty) (ListRes, error) {
	if _, err := auth.RequireAdmin(ctx); err != nil {
		return ListRes{}, err
	}
	return ListRes{Items: notes.All()}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(listAll, bridge.Before(auth.RequireAdmin))(w, r)
}

// #endregion
