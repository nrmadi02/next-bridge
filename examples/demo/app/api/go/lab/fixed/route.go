package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Step struct {
	Index int32 `json:"index"`
}

// count always sends the same chunks. In TypeScript, Next.js would prerender that with cacheComponents.
func count(ctx context.Context, _ bridge.Empty, emit bridge.Emitter[Step]) error {
	for i := range int32(3) {
		if err := emit(Step{Index: i}); err != nil {
			return err
		}
	}
	return nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Stream(count)(w, r)
}
