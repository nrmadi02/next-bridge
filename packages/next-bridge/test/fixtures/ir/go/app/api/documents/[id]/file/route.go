package route

import (
	"context"
	"net/http"
	"strings"

	"example.com/app/internal/shop"
	bridge "github.com/nrmadi02/next-bridge/go"
)

type DownloadReq struct {
	ID     string `path:"id"`
	Inline bool   `query:"inline,omitempty"`
}

func download(ctx context.Context, req DownloadReq) (bridge.FileResult, error) {
	return bridge.FileResult{Filename: req.ID + ".txt", Body: strings.NewReader("text"), Inline: req.Inline}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.File(download, bridge.WithErrors(shop.ErrLocked))(w, r)
}
