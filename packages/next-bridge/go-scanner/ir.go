package main

// The types in this file mirror src/codegen/ir.ts, which documents them.

type ScanResult struct {
	Version     int                 `json:"version"`
	Routes      []*RouteIR          `json:"routes"`
	Types       map[string]*TypeDef `json:"types"`
	Diagnostics []Diagnostic        `json:"diagnostics"`
	Watch       []string            `json:"watch"`
}

type RouteIR struct {
	Runtime   string       `json:"runtime"`
	Kind      string       `json:"kind"`
	Method    string       `json:"method"`
	Path      string       `json:"path"`
	Namespace []string     `json:"namespace"`
	Name      string       `json:"name"`
	Params    []RouteParam `json:"params"`
	Input     string       `json:"input"`
	Body      bool         `json:"body"`
	Guard     string       `json:"guard,omitempty"`
	// Description must not reach the generated files, and neither must the one of a field.
	Description string         `json:"description,omitempty"`
	Source      SourceLocation `json:"source"`
	Go          GoTypes        `json:"go"`
}

type GoTypes struct {
	// Request is a *RequestType or an "empty" *TypeRef.
	Request  any       `json:"request"`
	Response *TypeRef  `json:"response"`
	Errors   []ErrorIR `json:"errors"`
}

type RouteParam struct {
	Name string `json:"name"`
	// CatchAll is false, "required", or "optional".
	CatchAll any `json:"catchAll"`
}

type SourceLocation struct {
	File string `json:"file"`
	Line int    `json:"line"`
}

type TypeDef struct {
	Name     string     `json:"name"`
	Package  string     `json:"package"`
	TypeArgs []*TypeRef `json:"typeArgs,omitempty"`
	Type     *TypeRef   `json:"type"`
}

type TypeRef struct {
	Kind   string   `json:"kind"`
	Format string   `json:"format,omitempty"`
	Items  *TypeRef `json:"items,omitempty"`
	Length *int64   `json:"length,omitempty"`
	// Values is a []string for "enum" and a *TypeRef for "map".
	Values any      `json:"values,omitempty"`
	Type   *TypeRef `json:"type,omitempty"`
	// Fields is only nil if the kind is not "struct".
	Fields []Field `json:"fields,omitzero"`
	ID     string  `json:"id,omitempty"`
}

type RequestType struct {
	Kind  string  `json:"kind"`
	Path  []Field `json:"path"`
	Query []Field `json:"query"`
	Form  []Field `json:"form"`
	Body  *Field  `json:"body"`
}

// Field is a StructField, or an InputField if Response is nil.
type Field struct {
	Name     string         `json:"name"`
	Type     *TypeRef       `json:"type"`
	Pointer  bool           `json:"pointer"`
	Quoted   bool           `json:"quoted,omitempty"`
	Request  Presence       `json:"request"`
	Validate []ValidateRule `json:"validate"`
	// Conditional is set if the rules may not run, depending on an embedded struct.
	Conditional bool      `json:"conditional,omitempty"`
	Description string    `json:"description,omitempty"`
	Response    *Presence `json:"response,omitempty"`
}

type Presence struct {
	Optional bool `json:"optional"`
	Nullable bool `json:"nullable"`
}

// ValidateRule is a NamedRule, or alternatives if AnyOf is set.
type ValidateRule struct {
	Rule  string         `json:"rule,omitempty"`
	Param *string        `json:"param,omitempty"`
	AnyOf []ValidateRule `json:"anyOf,omitempty"`
}

type ErrorIR struct {
	Code   string         `json:"code"`
	Status int64          `json:"status"`
	Data   *TypeRef       `json:"data"`
	Source SourceLocation `json:"source"`
}

type Diagnostic struct {
	Severity string `json:"severity"`
	Code     string `json:"code"`
	Message  string `json:"message"`
	Hint     string `json:"hint"`
	File     string `json:"file"`
	Line     int    `json:"line"`
}
