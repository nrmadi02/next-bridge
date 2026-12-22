package route

import (
	"context"
	"net/http"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type Files []*bridge.Upload

type Attachment = bridge.Upload

type Shared struct {
	Embedded *bridge.Upload `form:"embedded"`
}

type SaveReq struct {
	One      *bridge.Upload   `form:"one"`
	Required *bridge.Upload   `form:"required" validate:"required"`
	Empty    *bridge.Upload   `form:"empty,omitempty"`
	Zero     *bridge.Upload   `form:"zero,omitzero" validate:"omitempty,required"`
	Alias    *Attachment      `form:"alias"`
	Many     []*bridge.Upload `form:"many"`
	Few      []*bridge.Upload `form:"few" validate:"required,min=1,max=3,unique=Filename,dive,required"`
	Maybe    []*bridge.Upload `form:"maybe,omitempty" validate:"omitempty,len=2|len=4"`
	Named    Files            `form:"named"`
	Either   *bridge.Upload   `form:"either,omitempty" validate:"required_without=Link,excluded_with=Link"`
	Link     string           `form:"link"`
	Skipped  *bridge.Upload   `form:"skipped" validate:"-"`
	*Shared
	scratch *bridge.Upload
}

func save(ctx context.Context, req SaveReq) (bridge.Empty, error) {
	_ = req.scratch
	return bridge.Empty{}, nil
}

func POST(w http.ResponseWriter, r *http.Request) { bridge.Handle(save)(w, r) }

type RulesReq struct {
	Min      *bridge.Upload   `form:"min" validate:"min=1"`                          // want unknown-validate-rule
	Mime     *bridge.Upload   `form:"mime" validate:"required,image"`                // want unknown-validate-rule
	Or       *bridge.Upload   `form:"or" validate:"max=1|email"`                     // want unknown-validate-rule unknown-validate-rule
	Dive     *bridge.Upload   `form:"dive" validate:"dive"`                          // want unknown-validate-rule
	Typo     *bridge.Upload   `form:"typo" validate:"requierd"`                      // want unknown-validate-rule
	Items    []*bridge.Upload `form:"items" validate:"max=3,dive,max=1,unique=Size"` // want unknown-validate-rule unknown-validate-rule
	Unique   []*bridge.Upload `form:"unique" validate:"unique"`                      // want unknown-validate-rule
	Email    []*bridge.Upload `form:"email" validate:"email"`                        // want unknown-validate-rule
	Optional *bridge.Upload   `form:"optional,omitempty" validate:"required"`        // want validate-without-omitempty
	Count    []*bridge.Upload `form:"count,omitempty" validate:"min=1"`              // want validate-without-omitempty
}

func rules(ctx context.Context, req RulesReq) (bridge.Empty, error) { return bridge.Empty{}, nil }

func PUT(w http.ResponseWriter, r *http.Request) { bridge.Handle(rules)(w, r) }
