package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Product struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Price int    `json:"price"`
}

type GetReq struct {
	ID string `path:"id"`
}

func getById(ctx context.Context, req GetReq) (Product, error) {
	return Product{ID: req.ID, Name: "Lamp", Price: 20}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(getById)(w, r)
}

// #region update
type UpdateReq struct {
	ID   string `path:"id"`
	Body struct {
		Name  string `json:"name" validate:"min=3,max=60"`
		Price int    `json:"price" validate:"min=1"`
	}
}

func update(ctx context.Context, req UpdateReq) (Product, error) {
	return Product{ID: req.ID, Name: req.Body.Name, Price: req.Body.Price}, nil
}

// #endregion

func PATCH(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(update)(w, r)
}
