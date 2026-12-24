package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

// #region descriptions
type GetReq struct {
	// The ISBN, without dashes.
	ID string `path:"id" validate:"len=13"`
}

type Book struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	// In cents.
	Price int32 `json:"price"`
}

// Finds a book that is for sale.
func getById(ctx context.Context, req GetReq) (Book, error) {
	return Book{ID: req.ID, Title: "Book " + req.ID, Price: 1999}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(getById)(w, r)
}

// #endregion
