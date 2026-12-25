# Contributing

Bug reports, ideas, and pull requests are welcome. For a larger change, please [open an issue](https://github.com/nrmadi02/next-bridge/issues) first.

## Set up

You need Node.js 22.18 or later, pnpm 10, and Go 1.26 or later.

```bash
pnpm install
pnpm build
```

## Commands

| Command | What it does |
|---|---|
| `pnpm test` | Runs the TypeScript tests |
| `pnpm typecheck` | Runs `tsc`, including the tests of the types |
| `pnpm test:go` | Runs `go vet` and the Go tests |
| `pnpm --filter demo test` | Runs the same tests against the Go and TypeScript routes of the demo app |
| `pnpm test:docs` | Checks the code blocks and links of the docs, and runs [their examples](examples/docs) |
| `pnpm test:fresh-app` | Installs the package in a new Next.js app and uses it, with npm, pnpm, Yarn, and Bun |
| `pnpm test:docker` | Builds the images of the guide, and calls the app through nginx and Caddy. Needs Docker |
| `pnpm benchmark` | Measures what next-bridge adds to a [request](docs/guide/performance.md) |
| `pnpm vuln:go` | Checks the Go modules for known vulnerabilities |

## Folders

| Folder | Contents |
|---|---|
| [`packages/next-bridge/src`](packages/next-bridge/src) | Client, TypeScript SDK, code generator, and CLI |
| [`packages/next-bridge/go`](packages/next-bridge/go) | Go SDK |
| [`packages/next-bridge/go-scanner`](packages/next-bridge/go-scanner) | Program that reads `route.go` |
| [`packages/next-bridge/skills`](packages/next-bridge/skills) | Skill for AI agents |
| [`examples/demo`](examples/demo) | Demo app and contract tests |
| [`examples/docs`](examples/docs) | The code in the [README](README.md), the [guide](docs/guide/README.md), and the skill |

## Docs

The Go, TypeScript, and TSX code in the docs is copied from `examples/docs`, where the tests compile and run it. Change it there, then run `pnpm check:docs --write`.
