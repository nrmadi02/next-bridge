// Command go-scanner reads route.go files and prints a ScanResult as JSON.
// The output format is defined in src/codegen/ir.ts.
package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"

	// Keeps the dependency in go.mod until the scanner uses it.
	_ "golang.org/x/tools/go/packages"
)

// ScanResult mirrors ScanResult in src/codegen/ir.ts.
type ScanResult struct {
	Version     int            `json:"version"`
	Routes      []any          `json:"routes"`
	Types       map[string]any `json:"types"`
	Diagnostics []any          `json:"diagnostics"`
	Watch       []string       `json:"watch"`
}

func run(out io.Writer) error {
	return json.NewEncoder(out).Encode(ScanResult{
		Version:     1,
		Routes:      []any{},
		Types:       map[string]any{},
		Diagnostics: []any{},
		Watch:       []string{},
	})
}

func main() {
	if err := run(os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
