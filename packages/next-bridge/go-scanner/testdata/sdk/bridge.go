// Package bridge is a stub with the public API of the SDK that the scanner looks at. It is never run.
package bridge

import (
	"context"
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

func Request(ctx context.Context) *http.Request { panic("stub") }

func Handle[Req, Res any](fn func(context.Context, Req) (Res, error), opts ...Option) http.HandlerFunc {
	panic("stub")
}

type Emitter[Chunk any] func(chunk Chunk) error

func Stream[Req, Chunk any](fn func(context.Context, Req, Emitter[Chunk]) error, opts ...Option) http.HandlerFunc {
	panic("stub")
}
