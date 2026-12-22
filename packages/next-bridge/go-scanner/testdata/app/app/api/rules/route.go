package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Nested struct {
	Next *Nested `json:"next"`
	Typo string  `json:"typo" validate:"mni=1"` // want unknown-validate-rule
}

type RulesReq struct {
	Good struct { // want untagged-request-field
		Alias string            `validate:"iscolor|len=0,required_if=A b"`
		Keys  map[string]string `validate:"omitempty,dive,keys,min=1,endkeys,required"`
		Utf   string            `validate:"excludes=0x2C|contains=0x7C"`
		Skip  struct {
			X string `validate:"nope"`
		} `validate:"-"`
	} `json:"-"`
	Body struct {
		Items   map[string][]*Nested `json:"items" validate:"dive,dive"`
		Or      string               `json:"or" validate:"len=0|mxa=3"`          // want unknown-validate-rule
		Dive    []string             `json:"dive" validate:"dive,uid"`           // want unknown-validate-rule
		Space   string               `json:"space" validate:"min=1, max=3"`      // want unknown-validate-rule
		Empty   string               `json:"empty" validate:"min=1,"`            // want unknown-validate-rule
		Special string               `json:"special" validate:"omitempty|min=1"` // want unknown-validate-rule
		Keys    map[string]string    `json:"keys" validate:"keys,min=1,endkeys"` // want unknown-validate-rule
		Hidden  string               `json:"-" validate:"unknown"`               // want unknown-validate-rule
	}
}

func (r *RulesReq) Validate() error { return nil } // want invalid-validate-method

func rules(ctx context.Context, req RulesReq) (bridge.Empty, error) { return bridge.Empty{}, nil }

func POST(w http.ResponseWriter, r *http.Request) { bridge.Handle(rules)(w, r) }

type SignatureReq struct{ Body string }

func (r SignatureReq) Validate(ctx context.Context) error { return nil } // want invalid-validate-method

func signature(ctx context.Context, req SignatureReq) (bridge.Empty, error) {
	return bridge.Empty{}, nil
}

func PUT(w http.ResponseWriter, r *http.Request) { bridge.Handle(signature)(w, r) }

type ValidReq struct{ Body string }

func (r ValidReq) Validate() (err error) { return nil }

// ResponseOnly has a rule that nothing runs.
type ResponseOnly struct {
	A string `json:"a" validate:"custom"`
}

func valid(ctx context.Context, req ValidReq) (ResponseOnly, error) { return ResponseOnly{}, nil }

func PATCH(w http.ResponseWriter, r *http.Request) { bridge.Handle(valid)(w, r) }
