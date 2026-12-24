// Package rules has types with a method Validate that belong to another module.
package rules

import "errors"

type Range struct {
	From int `json:"from"`
	To   int `json:"to"`
}

func (r Range) Validate() error {
	if r.From > r.To {
		return errors.New("from is after to")
	}
	return nil
}

// Wrap has the fields of a type whose name other packages cannot use.
type Wrap struct{ base }

type base struct {
	Range Range `json:"range"` // want uncalled-validate-method
}
