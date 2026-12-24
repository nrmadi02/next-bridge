import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Diagnostic, NextOptions, ScanResult } from "../ir";
import { buildDocument, type OpenApiDocument } from "./document";
import { goSchemas } from "./go-schemas";
import { readTypeScript } from "./read-typescript";

export type DescribeOptions = {
  /** The folder with next.config. */
  root: string;
  /** Of all routes, without errors. `generate` must have run after it, because routes can use its types. */
  scans: Iterable<ScanResult>;
  /** `typescript.tsconfigPath` of next.config, relative to `root`. */
  tsconfigPath?: string;
} & NextOptions;

export type DescribeResult = { diagnostics: Diagnostic[]; document?: OpenApiDocument; warnings: string[] };

/** Makes the OpenAPI document of an app. There is none if the types of a route in TypeScript have errors. */
export async function describeApp({ root, scans, tsconfigPath, ...options }: DescribeOptions): Promise<DescribeResult> {
  const list = [...scans];
  const routes = list.flatMap((scan) => scan.routes);
  const types: ScanResult["types"] = Object.assign({}, ...list.map((scan) => scan.types));
  const { schemas: ts, diagnostics } = await readTypeScript({ root, routes, tsconfigPath });
  if (!ts) return { diagnostics, warnings: [] };
  const schemas = { go: goSchemas({ routes, types }), ts };
  return { diagnostics, ...buildDocument({ routes, schemas, info: await readInfo(root), ...options }) };
}

async function readInfo(root: string): Promise<{ title: string; version: string }> {
  const text = await readFile(join(root, "package.json"), "utf8").catch(() => "{}");
  const { name, version } = JSON.parse(text) as Record<string, unknown>;
  const textOr = (value: unknown, fallback: string) => (typeof value === "string" && value !== "" ? value : fallback);
  return { title: textOr(name, "API"), version: textOr(version, "0.0.0") };
}
