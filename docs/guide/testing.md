# Testing

A handler is a function that takes a request, so a test can call it without a server. next-bridge needs no test helpers: use `httptest` in Go, and the test runner that you like in TypeScript. The examples here use [Vitest](https://vitest.dev).

Such a test runs everything that next-bridge does with the request: the checks of the input, your handler, and the errors. It does not run `proxy.ts` or your Next.js config. For those, test the running app, for example with [Playwright](https://playwright.dev).

## Routes in Go

Put a `route_test.go` next to the `route.go`. Next.js and next-bridge ignore it, in `next dev` and in `next build`. This one is in `app/api/posts`, next to [this route](writing-routes.md#in-go):

<!-- source: go/app/api/posts/route_test.go -->
```go
package route

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func send(body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("POST", "/api/posts", strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	POST(w, r)
	return w
}

func TestCreate(t *testing.T) {
	w := send(`{"title":"Hello","status":"draft","tags":[]}`)
	if w.Code != http.StatusCreated {
		t.Fatalf("status %d: %s", w.Code, w.Body)
	}
	var post Created
	if err := json.Unmarshal(w.Body.Bytes(), &post); err != nil {
		t.Fatal(err)
	}
	if post.Title != "Hello" || post.Status != StatusDraft {
		t.Errorf("got %+v", post)
	}
}

func TestCreateWithUnknownStatus(t *testing.T) {
	w := send(`{"title":"Hello","status":"deleted","tags":[]}`)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), `"path":"body.status"`) {
		t.Errorf("status %d: %s", w.Code, w.Body)
	}
}
```

A `POST`, `PUT`, or `PATCH` with a JSON body needs the header `Content-Type`. Without it, the answer is `UNSUPPORTED_MEDIA_TYPE`.

### Path parameters

In the app, Next.js reads the parameters from the URL. In a test, set them with `SetPathValue`. Without it, the answer is a `VALIDATION_ERROR`. This test calls the `remove` handler from [Authentication](authentication.md#check-what-the-user-can-do), in `app/api/notes/[id]`:

<!-- source: go/app/api/notes/[id]/route_test.go -->
```go
package route

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"example.com/docs/internal/auth"
	"example.com/docs/internal/notes"
)

func send(id, session string) int {
	r := httptest.NewRequest("DELETE", "/api/notes/"+id, nil)
	r.SetPathValue("id", id) // Next.js does this in the app
	if session != "" {
		r.AddCookie(&http.Cookie{Name: "session", Value: session})
	}
	w := httptest.NewRecorder()
	DELETE(w, r)
	return w.Code
}

func TestRemove(t *testing.T) {
	note := notes.Add("ann", "Hello")
	if status := send(note.ID, ""); status != http.StatusUnauthorized {
		t.Errorf("without a session: %d", status)
	}

	session, err := auth.NewSession(t.Context(), auth.User{Name: "ann", Role: "member"})
	if err != nil {
		t.Fatal(err)
	}
	if status := send(note.ID, session); status != http.StatusNoContent {
		t.Errorf("as the owner: %d", status)
	}
}
```

Write such a test for each route that is not for everyone. next-bridge does not notice a missing check.

### Run the tests

Go does not accept the path of a folder such as `[id]`, so `go test ./...` fails. Run the tests of a route in its folder, with the names of the files:

```bash
cd "app/api/notes/[id]"
go test *.go
```

This runs the tests of all routes, for example in CI. If your app has a `src` folder, write `find src/app`:

```bash
find app -name '*_test.go' -exec dirname {} \; | sort -u |
  while read -r folder; do (cd "$folder" && go test *.go) || exit 1; done
```

Packages in other folders have no such names, so `go test ./internal/...` works.

A test and the packages that it imports are one process, so they share variables. Two routes in `next dev` [do not](writing-routes.md#go-modules).

## Routes in TypeScript

Install Vitest with `npm install --save-dev vitest`. If your files import from `@/`, add a `vitest.config.ts`:

<!-- source: shared/vitest.config.ts -->
```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { tsconfigPaths: true }, // for imports such as "@/lib/auth"
});
```

A handler takes a `NextRequest`, and the path parameters as a promise. This is `app/api/posts/route.test.ts`:

<!-- source: ts/app/api/posts/route.test.ts -->
```ts
import { NextRequest } from "next/server";
import { expect, test } from "vitest";
import { POST } from "./route";

function send(body: object) {
  const request = new NextRequest("http://test.local/api/posts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return POST(request, { params: Promise.resolve({}) });
}

test("creates a post", async () => {
  const response = await send({ title: "Hello", status: "draft", tags: [] });
  expect(response.status).toBe(201);
  expect(await response.json()).toMatchObject({ title: "Hello", status: "draft" });
});

test("rejects an unknown status", async () => {
  const response = await send({ title: "Hello", status: "deleted", tags: [] });
  expect(response.status).toBe(400);
  expect((await response.json()).data.issues).toMatchObject([{ path: "body.status" }]);
});
```

And this is `app/api/notes/[id]/route.test.ts`:

<!-- source: ts/app/api/notes/[id]/route.test.ts -->
```ts
import { NextRequest } from "next/server";
import { expect, test } from "vitest";
import { addNote } from "@/lib/notes";
import { newSession } from "@/lib/sessions";
import { DELETE } from "./route";

async function send(id: string, headers: HeadersInit = {}) {
  const request = new NextRequest(`http://test.local/api/notes/${id}`, { method: "DELETE", headers });
  const response = await DELETE(request, { params: Promise.resolve({ id }) });
  return response.status;
}

test("only a user with a session can remove a note", async () => {
  const note = addNote("ann", "Hello");
  expect(await send(note.id)).toBe(401);

  const session = await newSession({ name: "ann", role: "member" });
  expect(await send(note.id, { Cookie: `session=${session}` })).toBe(204);
});
```

Run them with `npx vitest run`.

`cookies()`, `headers()`, and `connection()` from Next.js only work in a request that Next.js handles. In such a test they throw, and the answer is an `INTERNAL_SERVER_ERROR`. For cookies and headers, use the `request` of the handler. Replace `connection()` in the test:

<!-- source: ts/app/api/health/route.test.ts#mock -->
```ts
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {}, // only works in a request of Next.js
}));
```

## Code that calls a route

The browser client works outside a browser if there is a `globalThis.location`. With the [`fetch` option](calling-routes.md#one-function-for-all-requests), the test gives the answer of the server:

<!-- source: shared/lib/api.test.ts -->
```ts
import { createClient } from "next-go-bridge/client";
import { expect, test, vi } from "vitest";
import { manifest } from "../.next-bridge/generated/manifest.client";
import { validators } from "../.next-bridge/generated/manifest.validators";

// The browser client needs `globalThis.location`, which Node.js does not have.
vi.stubGlobal("location", new URL("http://test.local"));

test("a locked post", async () => {
  const requests: string[] = [];
  const api = createClient(manifest, {
    validators,
    fetch: async (request) => {
      requests.push(`${request.method} ${request.url}`);
      const error = { code: "POST_LOCKED", message: "The post is locked", data: { lockedBy: "Ann" } };
      return Response.json(error, { status: 423 });
    },
  });

  const result = await api.posts.update.safe({ id: "1", body: { title: "New title" } });
  expect(result).toMatchObject({ ok: false, error: { code: "POST_LOCKED", data: { lockedBy: "Ann" } } });
  expect(requests).toEqual(["PATCH http://test.local/api/posts/1"]);
});
```

The client imports the generated files, so run `npx next typegen` first in a new clone. The input is checked as in the browser, and a wrong input does not reach your function.
