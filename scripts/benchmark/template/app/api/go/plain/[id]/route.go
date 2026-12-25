package route

import (
	"encoding/json"
	"net/http"
	"strconv"

	"github.com/go-playground/validator/v10"
)

var validate = validator.New(validator.WithRequiredStructEnabled())

type getInput struct {
	ID    string `validate:"max=20"`
	Limit int32  `validate:"min=1,max=100"`
}

type item struct {
	ID    string `json:"id"`
	Limit int32  `json:"limit"`
}

type postInput struct {
	ID   string `validate:"max=20"`
	Body struct {
		Title string   `json:"title" validate:"min=3,max=100"`
		Email string   `json:"email" validate:"email"`
		Count int32    `json:"count" validate:"min=1,max=1000"`
		Tags  []string `json:"tags" validate:"max=10,dive,min=1,max=20"`
	}
}

type post struct {
	ID    string   `json:"id"`
	Title string   `json:"title"`
	Email string   `json:"email"`
	Count int32    `json:"count"`
	Tags  []string `json:"tags"`
}

func send(w http.ResponseWriter, value any) {
	body, err := json.Marshal(value)
	if err != nil {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(body)
}

func GET(w http.ResponseWriter, r *http.Request) {
	limit, err := strconv.ParseInt(r.URL.Query().Get("limit"), 10, 32)
	input := getInput{ID: r.PathValue("id"), Limit: int32(limit)}
	if err != nil || validate.Struct(input) != nil {
		http.Error(w, "bad request", http.StatusBadRequest)
		return
	}
	send(w, item{ID: input.ID, Limit: input.Limit})
}

func POST(w http.ResponseWriter, r *http.Request) {
	input := postInput{ID: r.PathValue("id")}
	err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&input.Body)
	if err != nil || validate.Struct(input) != nil {
		http.Error(w, "bad request", http.StatusBadRequest)
		return
	}
	body := input.Body
	send(w, post{ID: input.ID, Title: body.Title, Email: body.Email, Count: body.Count, Tags: body.Tags})
}
