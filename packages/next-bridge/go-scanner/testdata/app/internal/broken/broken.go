package broken

import "example.com/app/internal/codes"

type Value struct {
	Code string `json:"code"`
}

func Bad() int { return codes.Gone } // want invalid-source
