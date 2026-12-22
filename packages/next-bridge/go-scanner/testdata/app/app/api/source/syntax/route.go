package route

import bridge "github.com/nrmadi02/next-bridge/go"

func GET(w http.ResponseWriter, r *http.Request { // want invalid-source
	bridge.Handle(get)(w, r)
}
