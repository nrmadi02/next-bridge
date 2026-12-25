# Streaming

A stream sends its response in chunks, for example the words of an answer while they are written. The caller reads the chunks with `for await`.

## Write a stream

These two routes do the same. Each is a whole `app/api/chat/route` file.

In Go, call `emit` for each chunk:

<!-- source: go/app/api/chat/route.go -->
```go
package route

import (
	"context"
	"net/http"
	"strings"
	"time"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type ChatReq struct {
	Body struct {
		Prompt string `json:"prompt" validate:"min=1,max=1000"`
	}
}

type ChatChunk struct {
	Text string `json:"text"`
}

type FilteredData struct {
	Word string `json:"word"`
}

var ErrFiltered = bridge.DefineError[FilteredData]("CONTENT_FILTERED", http.StatusUnprocessableEntity)

// Sends the prompt back, one word at a time.
func send(ctx context.Context, req ChatReq, emit bridge.Emitter[ChatChunk]) error {
	for _, word := range strings.Fields(req.Body.Prompt) {
		if word == "secret" {
			return ErrFiltered.New(FilteredData{Word: word}, "The answer was stopped by a filter")
		}
		if err := emit(ChatChunk{Text: word}); err != nil {
			return err
		}
		select {
		case <-time.After(100 * time.Millisecond):
		case <-ctx.Done(): // the client is gone
			return ctx.Err()
		}
	}
	return nil
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Stream(send, bridge.WithErrors(ErrFiltered))(w, r)
}
```

In TypeScript, use `yield` in a named `async function*`:

<!-- source: ts/app/api/chat/route.ts -->
```ts
import { setTimeout as sleep } from "node:timers/promises";
import { defineError, defineStream } from "next-go-bridge/server";
import { z } from "zod";

const ErrFiltered = defineError<{ word: string }>()("CONTENT_FILTERED", 422);

export const POST = defineStream({
  body: z.object({ prompt: z.string().min(1).max(1000) }),
  errors: [ErrFiltered],
  // Sends the prompt back, one word at a time.
  handler: async function* send({ body, signal }) {
    for (const word of body.prompt.split(/\s+/).filter(Boolean)) {
      if (word === "secret") throw ErrFiltered.new({ word }, "The answer was stopped by a filter");
      yield { text: word };
      await sleep(100, undefined, { signal }); // stops waiting when the client is gone
    }
  },
});
```

Input, validation, and errors work as in other routes. A chunk can be any type that a result can be, except nothing.

## Read a stream

<!-- source: shared/examples/streams.ts#read -->
```ts
for await (const chunk of api.chat.send.stream({ body: { prompt: "Tell me a story" } })) {
  answer += `${chunk.text} `;
}
```

- The request is sent when the loop starts.
- The result of `stream()` can be read only once. Call `stream()` again for a second request. A second loop over the same result throws a `TypeError`.
- This also works in Server Components and Server Actions, with `api` from `lib/api.server`.

If you leave the loop, the connection closes:

<!-- source: shared/examples/streams.ts#leave -->
```ts
for await (const chunk of api.chat.send.stream({ body: { prompt: "Tell me a story" } })) {
  first = chunk.text;
  break; // closes the connection, and the handler on the server stops
}
```

## In a React component

This component can stop the stream, and stops it when it is removed from the page:

<!-- source: shared/app/chat/chat.tsx -->
```tsx
"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api.client";

export function Chat() {
  const [prompt, setPrompt] = useState("Tell me a story");
  const [answer, setAnswer] = useState("");
  const [status, setStatus] = useState("ready");
  const running = useRef<AbortController>(null);

  // Stop the stream when the component is removed from the page.
  useEffect(() => () => running.current?.abort(), []);

  async function send() {
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    setAnswer("");
    setStatus("running");
    try {
      for await (const chunk of api.chat.send.stream({ body: { prompt } }, { signal: controller.signal })) {
        setAnswer((text) => `${text} ${chunk.text}`.trim());
      }
      setStatus("done");
    } catch (error) {
      if (running.current !== controller) return; // a newer stream has started
      if (controller.signal.aborted) setStatus("stopped");
      else if (api.chat.send.isError(error, "CONTENT_FILTERED")) setStatus(`filtered: ${error.data.word}`);
      else setStatus("failed");
    }
  }

  return (
    <section>
      <input aria-label="Prompt" value={prompt} onChange={(event) => setPrompt(event.target.value)} />
      <button onClick={send}>Send</button>
      <button onClick={() => running.current?.abort()}>Stop</button>
      <p data-testid="answer">{answer}</p>
      <p data-testid="status">{status}</p>
    </section>
  );
}
```

The `signal` ends the loop with an `AbortError`, also while it waits for a chunk.

## Stop work on the server

When the caller leaves the loop, aborts the `signal`, or closes the page, the handler gets a signal too:

- **Go:** `ctx.Done()` is closed, and `emit` returns an error. Pass `ctx` to everything that can wait, such as a database query. Wait for `ctx.Done()` in a `select`, as above.
- **TypeScript:** `signal` is aborted, and the generator stops at its next `yield`. `finally` blocks run. JavaScript cannot interrupt an `await`, so a slow operation runs to its end first. Pass `signal` to it, as above.

## Errors

It matters if the first chunk has been sent:

| | Before the first chunk | After the first chunk |
|---|---|---|
| Response | A JSON error, as in other routes | The last event of the stream |
| `error.status` | The status of the error, such as 422 | 200, because the status was already sent |
| Chunks | None | The caller gets the earlier ones first |

In both cases, the loop throws a `BridgeError`:

<!-- source: shared/examples/streams.ts#errors -->
```ts
const words: string[] = [];
try {
  for await (const chunk of api.chat.send.stream({ body: { prompt } })) {
    words.push(chunk.text);
  }
  return { words, end: "complete" };
} catch (error) {
  if (api.chat.send.isError(error, "CONTENT_FILTERED")) {
    // status is 422 before the first chunk, and 200 after it
    return { words, end: `filtered: ${error.data.word}`, status: error.status };
  }
  if (api.chat.send.isError(error, "STREAM_TRUNCATED")) {
    return { words, end: "the connection was lost" };
  }
  throw error;
}
```

`STREAM_TRUNCATED` means that the connection ended before the stream was complete, for example because the server stopped. The chunks so far are correct, but some are missing. That can include chunks that the server sent just before the break: a browser drops what your code has not read yet.

There is no reconnect and no resume. If you call `stream()` again, the handler starts from the beginning.

Set the status, headers, and cookies before the first chunk. Later changes have no effect.

## Timeouts and proxies

After the first chunk, next-bridge sends a sign of life every 15 seconds, so that a quiet stream stays open. **Before the first chunk, it sends nothing.** If the first chunk takes longer than the timeout of a proxy in front of your app, the proxy ends the request. Send an early chunk if the work takes long.

The response has headers that tell proxies not to buffer or change it. This is tested with nginx and Caddy, and no other proxy, see [Deployment](deployment.md#behind-a-reverse-proxy).

## Static streams

Do not use `export const dynamic = "force-static"` in the `route.ts` of a `GET` stream. Next.js then runs it once during the build, and sends the same chunks to everyone. next-bridge cannot detect this.

## The format

The response is a stream of [server-sent events](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events), so other programs can read it:

```text
event: data
data: {"text":"Hello"}

event: done
data: {}
```

The last event is `done`, or `error` with the JSON of the error. Lines that start with `:` are the signs of life.
