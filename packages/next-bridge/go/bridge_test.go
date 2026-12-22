package bridge

import (
	"encoding/json"
	"testing"
)

func TestEmptyHasNoFields(t *testing.T) {
	got, err := json.Marshal(Empty{})
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != "{}" {
		t.Fatalf("got %s, want {}", got)
	}
}
