package route

import (
	"context"
	"net/http"
	"os"
	"path/filepath"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type DownloadReq struct {
	ID string `path:"id" validate:"alphanum"`
}

func download(ctx context.Context, req DownloadReq) (bridge.FileResult, error) {
	file, err := os.Open(filepath.Join(os.TempDir(), "document-"+req.ID))
	if err != nil {
		return bridge.FileResult{}, bridge.NotFound("There is no such document")
	}
	return bridge.FileResult{
		Filename:    "Résumé.pdf",
		ContentType: "application/pdf",
		Body:        file, // next-bridge closes it
	}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.File(download)(w, r)
}
