// Package bridge is a stub with the public API of the SDK that the scanner looks at. It is never run.
package bridge

import (
	"context"
	"io"
	"mime/multipart"
	"net/http"
)

type Empty struct{}

type Option interface{ option() }

type DomainError interface{ domainError() }

type ErrorDef[T any] struct{}

func (ErrorDef[T]) domainError() {}

func (ErrorDef[T]) New(data T, message string) error { panic("stub") }

func DefineError[T any](code string, status int) ErrorDef[T] { panic("stub") }

func WithErrors(errs ...DomainError) Option { panic("stub") }

func MaxBodySize(bytes int64) Option { panic("stub") }

func Before[T any](guard func(context.Context) (T, error)) Option { panic("stub") }

func DefineGuard[T any](check func(context.Context) (T, error)) func(context.Context) (T, error) {
	panic("stub")
}

func Request(ctx context.Context) *http.Request { panic("stub") }

func Handle[Req, Res any](fn func(context.Context, Req) (Res, error), opts ...Option) http.HandlerFunc {
	panic("stub")
}

type Emitter[Chunk any] func(chunk Chunk) error

func Stream[Req, Chunk any](fn func(context.Context, Req, Emitter[Chunk]) error, opts ...Option) http.HandlerFunc {
	panic("stub")
}

type Upload struct {
	Filename    string
	ContentType string
	Size        int64
	header      *multipart.FileHeader
}

func (*Upload) Open() (multipart.File, error) { panic("stub") }

type FileResult struct {
	Filename    string
	ContentType string
	Body        io.Reader
	Inline      bool
}

func File[Req any](fn func(context.Context, Req) (FileResult, error), opts ...Option) http.HandlerFunc {
	panic("stub")
}
