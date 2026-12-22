// Package bridge turns typed Go functions into Next.js Route Handlers.
//
//	type GetReq struct {
//		ID string `path:"id" validate:"uuid"`
//	}
//
//	func getById(ctx context.Context, req GetReq) (Post, error) { ... }
//
//	func GET(w http.ResponseWriter, r *http.Request) {
//		bridge.Handle(getById)(w, r)
//	}
package bridge

// Empty means "no input" as a request type, "204 No Content" as a response type, and "no data" as
// the data type of an error.
type Empty struct{}
