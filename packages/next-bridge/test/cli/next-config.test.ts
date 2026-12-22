import { describe, expect, it } from "vitest";
import { editNextConfig } from "../../src/cli/next-config";

const edit = (source: string, { typescript = true, goRoutes = true } = {}) =>
  editNextConfig(source, { typescript, goRoutes });

const esm = `import { withNextBridge } from "next-go-bridge/config";\n`;

describe("editNextConfig", () => {
  const cases: [name: string, before: string, after: string][] = [
    [
      "the file of create-next-app",
      `import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
};

export default nextConfig;
`,
      `import type { NextConfig } from "next";
import { withNextBridge } from "next-go-bridge/config";

const nextConfig: NextConfig = {
  /* config options here */
  experimental: { goRoutes: true },
};

export default withNextBridge(nextConfig);
`,
    ],
    [
      "an object with satisfies",
      `import type { NextConfig } from 'next' // types\n\nexport default {\n\tbasePath: '/docs' // no comma\n} satisfies NextConfig\n`,
      `import type { NextConfig } from 'next' // types\nimport { withNextBridge } from 'next-go-bridge/config'\n\nexport default withNextBridge({\n\tbasePath: '/docs', // no comma\n\texperimental: { goRoutes: true }\n} satisfies NextConfig)\n`,
    ],
    [
      "existing experimental options",
      `const config = {\n  experimental: {\n    taint: true,\n    ...more,\n  },\n  ...{},\n};\nexport default config;\n`.replace("  ...{},\n", ""),
      `${esm}\nconst config = {\n  experimental: {\n    taint: true,\n    ...more,\n    goRoutes: true,\n  },\n};\nexport default withNextBridge(config);\n`,
    ],
    [
      "one line, with everything before the export in the same file",
      `export default { ...base, experimental: { taint: true } };`,
      `${esm}\nexport default withNextBridge({ ...base, experimental: { taint: true, goRoutes: true } });`,
    ],
    [
      "comments above the config",
      `// @ts-check\n\n/** @type {import('next').NextConfig} */\nconst nextConfig = {}\n\nmodule.exports = nextConfig\n`,
      `// @ts-check\n\nconst { withNextBridge } = require('next-go-bridge/config')\n\n/** @type {import('next').NextConfig} */\nconst nextConfig = { experimental: { goRoutes: true } }\n\nmodule.exports = withNextBridge(nextConfig)\n`,
    ],
    [
      "CommonJS with other modules and Windows line endings",
      `"use strict";\r\nconst path = require("path");\r\n\r\nmodule.exports = {\r\n  distDir: path.join("a", "b"),\r\n};\r\n`,
      `"use strict";\r\nconst path = require("path");\r\nconst { withNextBridge } = require("next-go-bridge/config");\r\n\r\nmodule.exports = withNextBridge({\r\n  distDir: path.join("a", "b"),\r\n  experimental: { goRoutes: true },\r\n});\r\n`,
    ],
    [
      "a config that is already wrapped",
      `${esm}export default withNextBridge({ experimental: {} });\n`,
      `${esm}export default withNextBridge({ experimental: { goRoutes: true } });\n`,
    ],
    ["a wrapper without a config", `${esm}export default withNextBridge();\n`, `${esm}export default withNextBridge({ experimental: { goRoutes: true } });\n`],
    [
      "another name for the wrapper",
      `import { withNextBridge as bridge } from "next-go-bridge/config";\nexport default bridge({ experimental: { goRoutes: true } });\n`,
      `import { withNextBridge as bridge } from "next-go-bridge/config";\nexport default bridge({ experimental: { goRoutes: true } });\n`,
    ],
  ];

  it.each(cases)("%s", (_name, before, after) => {
    const typescript = !before.includes("module.exports");
    expect(edit(before, { typescript })).toBe(after);
    expect(edit(after, { typescript })).toBe(after);
  });

  it("puts the require before the export, also if others come after it", () => {
    const after = `const path = require("path");\n`;
    expect(edit(`module.exports = { basePath: "/a" };\n${after}`, { typescript: false, goRoutes: false })).toBe(
      `const { withNextBridge } = require("next-go-bridge/config");\n\nmodule.exports = withNextBridge({ basePath: "/a" });\n${after}`,
    );
  });

  it("does not touch a config that is changed later", () => {
    expect(edit(`const config = {};\nObject.assign(config, { experimental: {} });\nexport default config;\n`)).toBeUndefined();
  });

  it("only wraps the config if there is no Go", () => {
    expect(edit("export default { ...base };\n", { goRoutes: false })).toBe(`${esm}\nexport default withNextBridge({ ...base });\n`);
    const wrapped = `${esm}export default async () => withNextBridge(other())();\n`;
    expect(edit(wrapped, { goRoutes: false })).toBe(wrapped);
  });

  it.each([
    ["a function", "export default () => ({});"],
    ["a function declaration", "export default function config() { return {}; }"],
    ["another wrapper", "const config = {};\nexport default withMDX(config);"],
    ["a promise", "export default Promise.resolve({});"],
    ["an imported config", `import config from "./base";\nexport default config;`],
    ["an export list", "const config = {};\nexport { config as default };"],
    ["no export", "const config = {};"],
    ["two exports", "module.exports = {};\nmodule.exports = {};"],
    ["a variable that changes", "let config = {};\nif (x) config = y;\nexport default config;"],
    ["an option that is set later", "const config = {};\nconfig.experimental = {};\nexport default config;"],
    ["options from elsewhere", "export default { ...base };"],
    ["options that may be replaced", "export default { experimental: {}, ...base };"],
    ["experimental options from elsewhere", "export default { experimental };"],
    ["Go routes that are turned off", "export default { experimental: { goRoutes: false } };"],
    ["a name that is taken", "const withNextBridge = 1;\nexport default {};"],
    ["a wrapped function", `${esm}export default withNextBridge(() => ({}));`],
    ["a syntax error", "export default {"],
    ["an empty file", ""],
  ])("does not guess with %s", (_name, source) => {
    expect(edit(source)).toBeUndefined();
  });
});
