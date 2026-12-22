package route

import (
	"context"
	"crypto/rand"
	"io"
	"net/http"
	"os"
	"path/filepath"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type UploadReq struct {
	Title       string           `form:"title" validate:"min=1,max=100"`
	File        *bridge.Upload   `form:"file"`
	Attachments []*bridge.Upload `form:"attachments,omitempty" validate:"omitempty,max=5"`
}

type Document struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Size        int    `json:"size"`
	Attachments int    `json:"attachments"`
}

func upload(ctx context.Context, req UploadReq) (Document, error) {
	source, err := req.File.Open()
	if err != nil {
		return Document{}, err
	}
	defer source.Close()

	id := rand.Text() // not the name from the browser, which could be anything
	target, err := os.Create(filepath.Join(os.TempDir(), "document-"+id))
	if err != nil {
		return Document{}, err
	}
	defer target.Close()
	if _, err := io.Copy(target, source); err != nil {
		return Document{}, err
	}
	return Document{ID: id, Name: req.File.Filename, Size: int(req.File.Size), Attachments: len(req.Attachments)}, nil
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(upload, bridge.MaxBodySize(5<<20))(w, r) // 5 MB for the whole form
}
