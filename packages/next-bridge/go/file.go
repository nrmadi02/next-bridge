package bridge

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
)

// FileResult is the file that a [File] handler sends.
type FileResult struct {
	// Filename is the name that the browser suggests for saving the file. It may contain any
	// characters. If it is empty, there is no suggestion.
	Filename string
	// ContentType is application/octet-stream if it is empty.
	ContentType string
	// Body is read until io.EOF. If it is an io.Closer, it is always closed, even if the handler
	// returns an error as well. It must not be nil, and cannot read from the body of the request.
	Body io.Reader
	// Inline lets the browser show the file instead of saving it. With an untrusted file, such as
	// HTML or SVG, that allows cross-site scripting.
	Inline bool
}

// File turns fn into an HTTP handler that sends a file. A request passes the same steps as in
// [Handle] before fn is called.
//
//	func download(ctx context.Context, req DownloadReq) (bridge.FileResult, error) {
//		f, err := os.Open(pathOf(req.ID))
//		if err != nil {
//			return bridge.FileResult{}, bridge.NotFound("There is no such file")
//		}
//		return bridge.FileResult{Filename: "report.pdf", ContentType: "application/pdf", Body: f}, nil
//	}
//
// The response starts when Body has returned its first bytes. An error or panic before that is an
// ordinary error response. A later one is logged and breaks the connection, so that the client does
// not take the file for complete.
//
// The context and the uploads can be used until Body is sent. A Body that waits for something should
// also wait for ctx.Done(), which is closed as soon as the client is gone.
func File[Req any](fn func(context.Context, Req) (FileResult, error), opts ...Option) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithCancel(r.Context())
		defer cancel()
		r = r.WithContext(ctx)
		cfg := newConfig()
		var files uploads
		defer files.remove(r.Context())
		d := &download{connection: newConnection(w, r, cancel), buffer: make([]byte, 32<<10)}
		defer d.unwatch()
		defer d.closeBody()

		var meta *ResponseMeta
		var result FileResult
		chunk, err := protect(func() ([]byte, error) {
			req, e, err := prepare[Req](r, &cfg, &files, opts)
			if err != nil {
				return nil, err
			}
			meta = e.response
			result, err = fn(e.context(), req)
			d.body = result.Body
			if err != nil {
				return nil, err
			}
			if err := result.check(meta.status); err != nil {
				return nil, err
			}
			return d.next()
		})
		if err != nil {
			problem := errorReply(r, &cfg, err)
			discardBody(r)
			problem.write(w)
			return
		}

		discardBody(r)
		header := w.Header()
		mergeHeader(header, meta.header)
		header.Set("Content-Type", cmp.Or(result.ContentType, "application/octet-stream"))
		header.Set("Content-Disposition", contentDisposition(result.Filename, result.Inline))
		w.WriteHeader(cmp.Or(meta.status, http.StatusOK))
		for {
			if len(chunk) > 0 && d.write(chunk) != nil {
				panic(http.ErrAbortHandler)
			}
			if d.ended {
				return
			}
			if chunk, err = protect(d.next); err != nil {
				internalError(r, err) // only writes the log
				panic(http.ErrAbortHandler)
			}
		}
	}
}

func (f *FileResult) check(status int) error {
	switch {
	case f.Body == nil:
		return errors.New("the Body of a bridge.FileResult must not be nil")
	case status == http.StatusNoContent || status == http.StatusResetContent:
		return fmt.Errorf("a file cannot have the status %d, because it has no body", status)
	case strings.ContainsFunc(f.ContentType, func(c rune) bool { return c < ' ' || c > '~' }):
		return fmt.Errorf("the content type %q has characters other than printable ASCII", f.ContentType)
	}
	return nil
}

// contentDisposition gives old clients a name of safe ASCII characters, and if that differs from
// filename, all others the exact name as in RFC 5987.
func contentDisposition(filename string, inline bool) string {
	header := "attachment"
	if inline {
		header = "inline"
	}
	if filename == "" {
		return header
	}
	filename = strings.ToValidUTF8(filename, "\uFFFD")
	safe := strings.Map(func(c rune) rune {
		if c < ' ' || c > '~' || strings.ContainsRune(`"\%`, c) {
			return '_'
		}
		return c
	}, filename)
	header += `; filename="` + safe + `"`
	if safe == filename {
		return header
	}
	encoded := []byte(header + "; filename*=UTF-8''")
	for _, c := range []byte(filename) {
		if isDigit(c) || 'a' <= c && c <= 'z' || 'A' <= c && c <= 'Z' || strings.IndexByte("!#$&+-.^_`|~", c) >= 0 {
			encoded = append(encoded, c)
		} else {
			encoded = fmt.Appendf(encoded, "%%%02X", c)
		}
	}
	return string(encoded)
}

// download sends one file.
type download struct {
	*connection
	body   io.Reader
	buffer []byte
	ended  bool // after io.EOF
}

// next returns the next bytes. There are none if the file has ended.
func (d *download) next() ([]byte, error) {
	for !d.gone() {
		n, err := d.body.Read(d.buffer)
		switch {
		case err == io.EOF:
			d.ended = true
			return d.buffer[:n], nil
		case err != nil && d.gone():
			return nil, fmt.Errorf("the client is gone: %w: %w", context.Canceled, err)
		case err != nil:
			return nil, err
		case n != 0:
			return d.buffer[:n], nil
		}
	}
	return nil, fmt.Errorf("the client is gone: %w", context.Canceled)
}

func (d *download) closeBody() {
	closer, ok := d.body.(io.Closer)
	if !ok {
		return
	}
	// The file is already sent, or the error is already known.
	if _, err := protect(func() (any, error) { _ = closer.Close(); return nil, nil }); err != nil {
		internalError(d.r, err)
	}
}
