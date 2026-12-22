# next-bridge

Call Next.js Route Handlers as typed TypeScript functions, whether they are written in Go (`route.go`) or TypeScript (`route.ts`).

> Work in progress. Nothing is published yet.

## Development

Requires Node 22.18+, pnpm 10, and Go 1.26+.

| Command | What it does |
|---|---|
| `pnpm install` | Install dependencies |
| `pnpm build` | Build the npm package |
| `pnpm test` | TypeScript tests |
| `pnpm typecheck` | `tsc`, including type-level tests |
| `pnpm test:go` | `go vet` and `go test -race` for both Go modules |
| `pnpm vuln:go` | `govulncheck` for both Go modules |

## License

MIT
