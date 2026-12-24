package notes

type Paging struct {
	// Page starts at 1.
	Page int `query:"page"`
}

type Note[T any] struct {
	// Meta is embedded, so its own comment is not used.
	Meta
	// Value is generic.
	Value T `json:"value"`
	// Inner is anonymous.
	Inner struct {
		// Deep is in an anonymous struct.
		Deep string `json:"deep"`
	} `json:"inner"`
	// Named is embedded under a name.
	*Named `json:"named"`
}

type Meta struct {
	// CreatedBy is promoted.
	CreatedBy string `json:"createdBy"`
}

type Named struct {
	A string
}
