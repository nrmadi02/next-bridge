# Performance

This page is about what next-bridge adds to the time of a request. The comparison is a plain Route Handler that does the same work: it reads a path parameter and a query or JSON body, checks them with the same library and rules, and sends the same JSON.

## The handler

Measured without HTTP, for a `POST` with a small JSON body:

| | Plain | With next-bridge | Added |
|---|---|---|---|
| Go, `bridge.Handle` | 3.0 µs | 4.4 µs | 1.3 µs |
| TypeScript, `defineHandler` | 10.5 µs | 12.0 µs | 1.5 µs |

A microsecond (µs) is a thousandth of a millisecond. next-bridge also does what the plain handlers leave out, such as the [check of the origin](limitations.md#requests), and in TypeScript the limit of the body.

## A request through Next.js

The same handlers in a standalone build, called on the same machine:

| Route | Time, one request at a time | Requests per second, 32 at a time |
|---|---|---|
| Go, `GET`, plain | 111 µs | 15,287 |
| Go, `GET`, next-bridge | 112 µs | 15,316 |
| Go, `POST`, plain | 118 µs | 15,009 |
| Go, `POST`, next-bridge | 120 µs | 14,936 |
| TypeScript, `GET`, plain | 158 µs | 7,057 |
| TypeScript, `GET`, next-bridge | 156 µs | 6,908 |
| TypeScript, `POST`, plain | 169 µs | 6,461 |
| TypeScript, `POST`, next-bridge | 170 µs | 6,333 |

**Nearly all of the time is Next.js and HTTP.** In Go, the difference is smaller than the changes from one round to the next. In TypeScript, next-bridge costs about 2 % of the requests per second, for a handler that does almost nothing. A single query to a database takes much longer than that.

## What the numbers do not say

- They are from one Apple M4 with macOS, Go 1.27.5, Node.js 22.23.4, and Next.js 16.5.3, on 2026-12-25. Other machines give other times, so compare only numbers from the same run.
- The program that sends the requests runs on the same machine, in one process. The numbers per second are not the limit of a server.
- Do not use them to choose between Go and TypeScript. The handlers have no work in which the languages would differ.
- Large bodies, streams, files, and the client in the browser are not measured. Nor is a real app under load.

## Measure it yourself

In a clone of [the repository](https://github.com/nrmadi02/next-bridge), after the [setup](../../CONTRIBUTING.md#set-up):

```bash
pnpm benchmark
```

It takes about two minutes. Close other programs first, because they change the results more than next-bridge does. The routes are in [`scripts/benchmark`](../../scripts/benchmark).
