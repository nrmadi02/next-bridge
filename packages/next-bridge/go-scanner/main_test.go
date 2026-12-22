package main

import (
	"strings"
	"testing"
)

func TestRunPrintsEmptyCollections(t *testing.T) {
	var out strings.Builder
	if err := run(&out); err != nil {
		t.Fatal(err)
	}
	want := `{"version":1,"routes":[],"types":{},"diagnostics":[],"watch":[]}` + "\n"
	if out.String() != want {
		t.Fatalf("got %s, want %s", out.String(), want)
	}
}
