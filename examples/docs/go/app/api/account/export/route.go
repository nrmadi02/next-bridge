package route

import (
	"context"
	"net/http"
	"strings"

	"example.com/docs/internal/tokens"
	bridge "github.com/nrmadi02/next-bridge/go"
)

func download(ctx context.Context, _ bridge.Empty) (bridge.FileResult, error) {
	user, err := tokens.RequireUser(ctx)
	if err != nil {
		return bridge.FileResult{}, err
	}
	return bridge.FileResult{Filename: "export.txt", ContentType: "text/plain", Body: strings.NewReader("data of " + user.Name)}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.File(download, bridge.Before(tokens.RequireUser))(w, r)
}
