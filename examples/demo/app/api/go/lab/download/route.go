package route

import (
	"context"
	"io"
	"net/http"

	"example.com/demo/internal/files"
	bridge "github.com/nrmadi02/next-bridge/go"
)

// fixed always sends the same file. In TypeScript, Next.js prerenders that with cacheComponents.
func fixed(ctx context.Context, _ bridge.Empty) (bridge.FileResult, error) {
	body := files.NewBody(ctx, "", 100_000, func() error { return io.EOF })
	return bridge.FileResult{Filename: "fixed é.bin", Body: body}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.File(fixed)(w, r)
}
