package route

import (
	"context"
	"net/http"

	"example.com/app/internal/notes"
	"example.com/shared/money"
	bridge "github.com/nrmadi02/next-bridge/go"
)

type commentReq struct {
	notes.Paging
	// Q is the text to look for.
	Q string `query:"q"`
	/*
		Sort has a block comment.
	*/
	Sort string `query:"sort"`
	// Body is what to save.
	Body struct {
		// Title is shown in lists.
		//
		// It has two paragraphs.
		Title string `json:"title"`
		// First and Second share a comment.
		First, Second string
		//nolint
		Lint string `json:"lint"`
		//#region mixed
		// Mixed has directives.
		// #endregion
		//nolint:errcheck // because
		//go:generate echo
		Mixed    string `json:"mixed"`
		Trailing string `json:"trailing"` // an internal remark

		// This comment does not belong to a field.

		Apart string `json:"apart"`
		// Notes are in another package.
		Notes []notes.Note[string] `json:"notes"`
		Price money.Price          `json:"price"`
	}
}

// #region handler
// comment saves a note.
//
//nolint:unused
func comment(ctx context.Context, req commentReq) (*notes.Note[int32], error) { return nil, nil }

// POST is only seen by Next.
func POST(w http.ResponseWriter, r *http.Request) { bridge.Handle(comment)(w, r) }
