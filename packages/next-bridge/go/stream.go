package bridge

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"
	"reflect"
	"sync"
	"time"
)

// heartbeatInterval keeps proxies from closing a connection on which nothing happens.
const heartbeatInterval = 15 * time.Second

// Emitter sends one chunk to the client. It is safe for concurrent use. An error means that the
// chunk was not sent: it has no JSON representation, the client is gone, or the handler has already
// returned. If the client is gone, errors.Is(err, context.Canceled) is true.
type Emitter[Chunk any] func(chunk Chunk) error

// Stream turns fn into an HTTP handler that sends chunks as server-sent events. A request passes the
// same steps as in [Handle] before fn is called.
//
//	func count(ctx context.Context, req CountReq, emit bridge.Emitter[int]) error {
//		for i := range req.To {
//			if err := emit(i); err != nil {
//				return err
//			}
//		}
//		return nil
//	}
//
// The response starts with the first chunk. An error before that is an ordinary error response.
// Later errors are sent as the last event of the stream, with the same content. A slow handler
// should wait for ctx.Done() too, which is closed as soon as the client is gone.
//
// If a request has a body but Req has no field Body, the server only notices that the client is gone
// after the body is read. That happens with the first chunk, or when fn reads it from [Request].
// Fields with a `form` tag count as a Body here.
//
// Chunk cannot be [Empty].
func Stream[Req, Chunk any](fn func(context.Context, Req, Emitter[Chunk]) error, opts ...Option) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithCancel(r.Context())
		defer cancel()
		r = r.WithContext(ctx)
		cfg := newConfig()
		s := newStreamWriter(w, r, cancel)
		defer s.release()

		_, err := protect(func() (*reply, error) {
			if reflect.TypeFor[Chunk]() == reflect.TypeFor[Empty]() {
				return nil, errors.New("the chunks of a stream cannot be bridge.Empty")
			}
			var files uploads
			defer files.remove(r.Context())
			req, e, err := prepare[Req](r, &cfg, &files, opts)
			if err != nil {
				return nil, err
			}
			s.meta, s.heartbeat = e.response, cfg.heartbeat
			return nil, fn(e.context(), req, func(chunk Chunk) error {
				data, err := encodeJSON(reflect.ValueOf(&chunk).Elem())
				if err != nil {
					return err
				}
				return s.emit(data)
			})
		})
		s.close()
		s.finish(&cfg, err)
	}
}

// streamWriter writes the events of one response.
type streamWriter struct {
	*connection
	meta      *ResponseMeta
	heartbeat time.Duration

	mu      sync.Mutex // protects w and the fields below until close has returned
	started bool
	closed  bool

	stop    chan struct{} // ends the heartbeat
	stopped sync.WaitGroup
}

func newStreamWriter(w http.ResponseWriter, r *http.Request, cancel context.CancelFunc) *streamWriter {
	return &streamWriter{connection: newConnection(w, r, cancel), stop: make(chan struct{})}
}

// connection sends a response in several parts.
type connection struct {
	w       http.ResponseWriter
	control *http.ResponseController
	r       *http.Request
	cancel  context.CancelFunc // cancels the context of r
	unwatch func()             // must be called before the handler returns
}

func newConnection(w http.ResponseWriter, r *http.Request, cancel context.CancelFunc) *connection {
	c := &connection{w: w, control: http.NewResponseController(w), r: r, cancel: cancel}
	// A write blocks while the client does not read. If the client is gone, nothing else may end it.
	watched := make(chan struct{})
	unregister := context.AfterFunc(r.Context(), func() {
		defer close(watched)
		if c.gone() {
			_ = c.control.SetWriteDeadline(time.Unix(1, 0)) // not every writer supports it
		}
	})
	c.unwatch = func() {
		if !unregister() {
			<-watched
		}
	}
	return c
}

// gone says whether the client is gone. After a deadline, it still waits for the response.
func (c *connection) gone() bool { return errors.Is(c.r.Context().Err(), context.Canceled) }

// write sends data without waiting for more.
func (c *connection) write(data []byte) error {
	_, err := c.w.Write(data)
	if err == nil {
		err = c.control.Flush()
	}
	if err == nil || errors.Is(err, http.ErrNotSupported) {
		return nil
	}
	c.cancel() // the server may not know yet that the client is gone
	return fmt.Errorf("the client is gone: %w: %w", context.Canceled, err)
}

func (s *streamWriter) emit(data []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return errors.New("bridge: emit was called after the handler returned")
	}
	if err := s.r.Context().Err(); err != nil {
		return err
	}
	first := !s.started
	if err := s.start(); err != nil {
		return err
	}
	if err := s.event("data", data); err != nil {
		return err
	}
	if first {
		s.stopped.Go(s.beat)
	}
	return nil
}

// start sets the status and the headers, unless that has happened already.
func (s *streamWriter) start() error {
	if s.started {
		return nil
	}
	status := cmp.Or(s.meta.status, http.StatusOK)
	if status == http.StatusNoContent || status == http.StatusResetContent {
		return fmt.Errorf("a stream cannot have the status %d, because it has no body", status)
	}
	s.started = true
	discardBody(s.r)
	header := s.w.Header()
	mergeHeader(header, s.meta.header)
	header.Set("Content-Type", "text/event-stream")
	header.Set("Cache-Control", "no-cache, no-transform")
	header.Set("X-Accel-Buffering", "no")
	s.w.WriteHeader(status)
	return nil
}

func (s *streamWriter) event(name string, data []byte) error {
	return s.write(fmt.Appendf(nil, "event: %s\ndata: %s\n\n", name, data))
}

func (s *streamWriter) beat() {
	ticker := time.NewTicker(s.heartbeat)
	defer ticker.Stop()
	for {
		select {
		case <-s.stop:
			return
		case <-s.r.Context().Done():
			return
		case <-ticker.C:
			if !s.ping() {
				return
			}
		}
	}
}

func (s *streamWriter) ping() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return !s.closed && s.r.Context().Err() == nil && s.write([]byte(": ping\n\n")) == nil
}

// close makes emit fail and ends the heartbeat. Afterwards, only the caller uses w.
func (s *streamWriter) close() {
	s.mu.Lock()
	wasClosed := s.closed
	s.closed = true
	s.mu.Unlock()
	if !wasClosed {
		close(s.stop)
	}
	s.stopped.Wait()
}

// release waits until no goroutine uses w. It also runs if the handler does not return normally.
func (s *streamWriter) release() {
	s.close()
	s.unwatch()
}

// finish sends the last event, or the whole response if there was no event yet.
func (s *streamWriter) finish(cfg *config, err error) {
	if err == nil && !s.gone() {
		if err = s.start(); err == nil {
			_ = s.event("done", []byte("{}"))
			return
		}
	}
	if err == nil {
		return
	}
	result := errorReply(s.r, cfg, err) // also writes the log
	switch {
	case s.gone():
	case s.started:
		_ = s.event("error", result.body)
	default:
		discardBody(s.r)
		result.write(s.w)
	}
}
