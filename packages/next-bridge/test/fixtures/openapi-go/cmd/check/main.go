// Command check answers each request on stdin with one line: the status, a space, and the body.
// A request is a JSON object with either a body or a query.
package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"

	check "github.com/nrmadi02/next-bridge/go/app/api/check"
	search "github.com/nrmadi02/next-bridge/go/app/api/search"
)

func main() {
	in := json.NewDecoder(bufio.NewReader(os.Stdin))
	out := bufio.NewWriter(os.Stdout)
	defer out.Flush()
	for in.More() {
		var input struct{ Body, Query string }
		if err := in.Decode(&input); err != nil {
			panic(err)
		}
		w := httptest.NewRecorder()
		if input.Body != "" {
			r := httptest.NewRequest("POST", "/api/check", strings.NewReader(input.Body))
			r.Header.Set("Content-Type", "application/json")
			http.HandlerFunc(check.POST).ServeHTTP(w, r)
		} else {
			http.HandlerFunc(search.GET).ServeHTTP(w, httptest.NewRequest("GET", "/api/search?"+input.Query, nil))
		}
		fmt.Fprintf(out, "%d %s\n", w.Code, w.Body)
	}
}
