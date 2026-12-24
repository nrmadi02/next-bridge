package route

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type UploadReq struct {
	File *bridge.Upload `form:"file"`
}

type Document struct {
	Size int32 `json:"size"`
}

type DownloadReq struct {
	Size int32 `query:"size"`
	// Broken fails after Size bytes.
	Broken *bool `query:"broken"`
}

type broken struct{}

func (broken) Read([]byte) (int, error) {
	time.Sleep(500 * time.Millisecond) // the start of the file has to arrive first
	return 0, errors.New("this download breaks on purpose")
}

func upload(ctx context.Context, req UploadReq) (Document, error) {
	file, err := req.File.Open()
	if err != nil {
		return Document{}, err
	}
	defer file.Close()
	size, err := io.Copy(io.Discard, file)
	return Document{Size: int32(size)}, err
}

func download(ctx context.Context, req DownloadReq) (bridge.FileResult, error) {
	var body io.Reader = strings.NewReader(strings.Repeat("x", int(req.Size)))
	if req.Broken != nil && *req.Broken {
		body = io.MultiReader(body, broken{})
	}
	return bridge.FileResult{Filename: "document.txt", Body: body}, nil
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(upload)(w, r)
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.File(download)(w, r)
}
