package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type GetReq struct {
	ID string `path:"id" validate:"min=2"`
}

type Person struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

func getById(ctx context.Context, req GetReq) (Person, error) {
	return Person{ID: req.ID, Name: "Go"}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(getById)(w, r)
}
