// Command go-scanner reads route.go files and prints a ScanResult as JSON.
// The output format is defined in src/codegen/ir.ts.
//
// The input is a JSON object on stdin:
//
//	{"root": "/path/to/app", "files": ["app/api/post/[id]/route.go"]}
//
// Root is the folder with next.config. Files are relative to root. Problems in the scanned code are
// diagnostics in the result; the exit code is only non-zero if the scanner itself cannot run.
//
// With the argument "driver", it is a packages driver for gopls instead, see driver.go. It is the same
// program, so that everything that compiles the scanner also makes the driver available:
//
//	go-scanner driver /path/to/app [pattern...]
//
// Without the folder of the app, it does nothing, which tells whether the program runs on this system.
package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
)

type Input struct {
	Root  string   `json:"root"`
	Files []string `json:"files"`
}

func run(in io.Reader, out io.Writer) error {
	var input Input
	if err := json.NewDecoder(in).Decode(&input); err != nil {
		return fmt.Errorf("reading input: %w", err)
	}
	result, err := scan(input.Root, input.Files)
	if err != nil {
		return err
	}
	enc := json.NewEncoder(out)
	enc.SetEscapeHTML(false)
	return enc.Encode(result)
}

func main() {
	if len(os.Args) > 1 && os.Args[1] == "driver" {
		if len(os.Args) == 2 {
			return
		}
		cwd, err := os.Getwd()
		if err == nil {
			err = drive(os.Args[2], cwd, os.Args[3:], os.Stdin, os.Stdout)
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, "next-bridge driver:", err)
			os.Exit(1)
		}
		return
	}
	if err := run(os.Stdin, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, "go-scanner:", err)
		os.Exit(1)
	}
}
