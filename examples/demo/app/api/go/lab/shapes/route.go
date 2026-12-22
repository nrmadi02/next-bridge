package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Node struct {
	Name     string `json:"name"`
	Children []Node `json:"children"`
}

type Shapes struct {
	NilSlice       []string         `json:"nilSlice"`
	NilMap         map[string]int32 `json:"nilMap"`
	NilBytes       []byte           `json:"nilBytes"`
	Bytes          []byte           `json:"bytes"`
	NullPointer    *string          `json:"nullPointer"`
	Pointer        *string          `json:"pointer"`
	OmittedPointer *string          `json:"omittedPointer,omitempty"`
	OmittedText    string           `json:"omittedText,omitempty"`
	OmittedSlice   []string         `json:"omittedSlice,omitempty"`
	ZeroText       string           `json:"zeroText"`
	ZeroNumber     int32            `json:"zeroNumber"`
	Tree           Node             `json:"tree"`
	Unicode        string           `json:"unicode"`
	Large          float64          `json:"large"`
	Small          float64          `json:"small"`
	Quoted         int64            `json:"quoted,string"`
}

func get(ctx context.Context, _ bridge.Empty) (Shapes, error) {
	text := ""
	return Shapes{
		Bytes:   []byte("hi?>"),
		Pointer: &text,
		Tree:    Node{Name: "root", Children: []Node{{Name: "leaf"}}},
		Unicode: "<b>&amp; ✓ é 😀 \u2028 \x00",
		Large:   1e21,
		Small:   0.1,
		Quoted:  9007199254740993,
	}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(get)(w, r)
}
