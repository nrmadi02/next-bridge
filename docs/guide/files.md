# Uploads and downloads

A route can receive files in a form, and send a file as its response.

## Receive files

These two routes do the same. Each is a whole `app/api/documents/route` file.

In Go, use `*bridge.Upload` for one file and `[]*bridge.Upload` for several, with a `form` tag:

<!-- source: go/app/api/documents/route.go -->
```go
package route

import (
	"context"
	"crypto/rand"
	"io"
	"net/http"
	"os"
	"path/filepath"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type UploadReq struct {
	Title       string           `form:"title" validate:"min=1,max=100"`
	File        *bridge.Upload   `form:"file"`
	Attachments []*bridge.Upload `form:"attachments,omitempty" validate:"omitempty,max=5"`
}

type Document struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Size        int    `json:"size"`
	Attachments int    `json:"attachments"`
}

func upload(ctx context.Context, req UploadReq) (Document, error) {
	source, err := req.File.Open()
	if err != nil {
		return Document{}, err
	}
	defer source.Close()

	id := rand.Text() // not the name from the browser, which could be anything
	target, err := os.Create(filepath.Join(os.TempDir(), "document-"+id))
	if err != nil {
		return Document{}, err
	}
	defer target.Close()
	if _, err := io.Copy(target, source); err != nil {
		return Document{}, err
	}
	return Document{ID: id, Name: req.File.Filename, Size: int(req.File.Size), Attachments: len(req.Attachments)}, nil
}

func POST(w http.ResponseWriter, r *http.Request) {
	bridge.Handle(upload, bridge.MaxBodySize(5<<20))(w, r) // 5 MB for the whole form
}
```

In TypeScript, use the `form` option. A file arrives as a `File`. List the names of arrays in `arrays`:

<!-- source: ts/app/api/documents/route.ts -->
```ts
import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";

export const POST = defineHandler({
  form: z.object({
    title: z.string().min(1).max(100),
    file: z.file(),
    attachments: z.array(z.file()).max(5).optional(),
  }),
  arrays: ["attachments"],
  maxBodySize: 5 * 1024 * 1024, // 5 MB for the whole form
  handler: async function upload({ form }) {
    const id = randomBytes(16).toString("hex"); // not the name from the browser, which could be anything
    await writeFile(join(tmpdir(), `document-${id}`), Buffer.from(await form.file.arrayBuffer()));
    return { id, name: form.file.name, size: form.file.size, attachments: form.attachments?.length ?? 0 };
  },
});
```

- Text, numbers, booleans, and dates can be in the same form. They follow the same rules as in the query.
- In Go, a `*bridge.Upload` is **required**, unlike other pointers. With `omitempty` in the `form` tag it is optional, and `nil` if there is no file.
- A required list can still be empty, because a form cannot show the difference between an empty list and none. To require a file, use `min=1` in Go, and `.min(1)` in Zod.
- A form cannot be combined with a JSON body or query parameters, and not with `GET`. Path parameters are fine.
- `bridge.Stream` and `defineStream` accept forms too.

> [!WARNING]
> The caller chooses the file name and the content type. Do not use the name as a path, and do not trust the type.

In Go, an upload can be opened until the handler returns. Copy what you need for longer, for example for a goroutine. Up to 1 MB of the files is in memory, and the rest is in a temporary file that next-bridge deletes. In TypeScript, the whole form is in memory.

## Send files from the browser

Pass a `File`. A route in Go also accepts a `Blob`, but `z.file()` in TypeScript does not. The fields are at the top level of the input, next to the path parameters:

<!-- source: shared/examples/files.ts#upload -->
```ts
const document = await api.documents.upload({ title: "Contract", file, attachments: [scan] });
console.log(document.id, document.size);
```

next-bridge sends a `FormData`, and the browser sets its content type. There is no progress of an upload, because `fetch` does not report it.

This component uploads the file of an `<input>`, and then shows a link to download it:

<!-- source: shared/app/documents/upload-form.tsx -->
```tsx
"use client";

import { type FormEvent, useState } from "react";
import { api } from "@/lib/api.client";

export function UploadForm() {
  const [id, setId] = useState<string>();
  const [error, setError] = useState("");

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const file = new FormData(event.currentTarget).get("file") as File;
    const result = await api.documents.upload.safe({ title: "Contract", file });
    setId(result.ok ? result.data.id : undefined);
    setError(result.ok ? "" : result.error.code);
  }

  return (
    <form onSubmit={send}>
      <input type="file" name="file" aria-label="File" required />
      <button>Upload</button>
      {error && <p>{error}</p>}
      {id && (
        <a href={api.documents.download.url(id)} download>
          Download
        </a>
      )}
    </form>
  );
}
```

To show problems next to the inputs, use a [form library](forms.md#upload-a-file).

## Size limits

The limit of a form is **10 MB**, for all of its files and fields together. Change it with `bridge.MaxBodySize` or `maxBodySize`, as above. A larger form fails with `PAYLOAD_TOO_LARGE`.

If your app has a `proxy.ts` that matches the route, there is a second limit. Next.js cuts off every body after 10 MB, and only writes a warning to the log. The route then gets half a form, and the call fails with `BAD_REQUEST`. To accept more, raise both limits:

<!-- fragment: a part of next.config -->
```js
// next.config
experimental: {
  proxyClientMaxBodySize: "50mb",
}
```

You can also exclude the route in the `matcher` of `proxy.ts`. Then this limit does not apply.

## Send a file as the response

In Go, use `bridge.File`. `Body` is any `io.Reader`, and is closed for you if it has a `Close` method:

<!-- source: go/app/api/documents/[id]/route.go -->
```go
package route

import (
	"context"
	"net/http"
	"os"
	"path/filepath"

	bridge "github.com/nrmadi02/next-bridge/go"
)

type DownloadReq struct {
	ID string `path:"id" validate:"alphanum"`
}

func download(ctx context.Context, req DownloadReq) (bridge.FileResult, error) {
	file, err := os.Open(filepath.Join(os.TempDir(), "document-"+req.ID))
	if err != nil {
		return bridge.FileResult{}, bridge.NotFound("There is no such document")
	}
	return bridge.FileResult{
		Filename:    "Résumé.pdf",
		ContentType: "application/pdf",
		Body:        file, // next-bridge closes it
	}, nil
}

func GET(w http.ResponseWriter, r *http.Request) {
	bridge.File(download)(w, r)
}
```

In TypeScript, use `defineFile`. `body` is a `ReadableStream`, a `Blob`, bytes, or a string:

<!-- source: ts/app/api/documents/[id]/route.ts -->
```ts
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { defineFile, ErrNotFound } from "next-go-bridge/server";
import { z } from "zod";

export const GET = defineFile({
  params: z.object({ id: z.string().regex(/^[a-zA-Z0-9]+$/) }),
  handler: async function download({ params }) {
    const file = await open(join(tmpdir(), `document-${params.id}`)).catch(() => {
      throw ErrNotFound.new("There is no such document");
    });
    return {
      filename: "Résumé.pdf",
      contentType: "application/pdf",
      // The types of streams in Node.js and in browsers differ, so TypeScript needs the cast.
      body: Readable.toWeb(file.createReadStream()) as ReadableStream<Uint8Array>,
    };
  },
});
```

- The file is sent while it is read, so it can be larger than the memory.
- The name can contain any characters. Without a content type, `application/octet-stream` is sent.
- Browsers save the file. With `Inline: true` or `inline: true`, they show it instead. Do not do that with files from users: an HTML or SVG file can run scripts on your site.
- If the caller leaves, `Body` is closed, and `body` is cancelled. In Go, a `Body` that waits for something should also wait for `ctx.Done()`.

## Download a file

With a link, the browser saves the file itself. This is best for large files. `url` works for `GET` routes, as in the component above:

```text
<a href={api.documents.download.url(id)} download>
```

If your code needs the content, call the route:

<!-- source: shared/examples/files.ts#download -->
```ts
const { blob, filename, contentType } = await api.documents.download(id);
```

- `blob` has the whole file, so it must fit in memory.
- `filename` is `undefined` if the route gives no name.
- `safe`, `isError`, and `url` work as for other routes. There is no `withMeta`.

> [!IMPORTANT]
> A Server Component cannot pass a `Blob` to a Client Component, so it cannot pass on a download. Pass the URL instead, or call the route in the Client Component.

## When a download fails

| | Before the first byte | After the first byte |
|---|---|---|
| Response | A JSON error, as in other routes | The connection breaks |
| `api` call | The error of the route | `NETWORK_ERROR` |
| Link | Depends on the browser | A failed download |

The connection breaks on purpose. Otherwise, half a file would look like a complete one. The error is in the log of the server. Next.js adds lines of its own, such as `failed to pipe response` or `net/http: abort Handler`.

> [!WARNING]
> A reverse proxy in front of Next.js must use HTTP/1.1 or later to reach it. In HTTP/1.0, a broken connection looks like the end of the file, so half a file looks complete. For nginx, set `proxy_http_version 1.1`. Caddy uses HTTP/1.1 by default.
>
> If a download fails at once, a proxy can answer with an error of its own, such as an empty 502. The `api` call then fails with `INVALID_RESPONSE` instead of `NETWORK_ERROR`.
