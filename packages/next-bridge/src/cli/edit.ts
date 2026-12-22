import { parseExpression } from "@babel/parser";
import * as t from "@babel/types";

export type Edit = { at: number; text: string };

export function applyEdits(source: string, edits: Edit[]): string {
  // Stable, so edits at the same position stay in order.
  for (const { at, text } of edits.toSorted((a, b) => a.at - b.at).reverse()) {
    source = source.slice(0, at) + text + source.slice(at);
  }
  return source;
}

export const eolOf = (source: string): string => (source.includes("\r\n") ? "\r\n" : "\n");

/** One level of indentation, as used in the file. */
export const stepOf = (source: string): string => /^([ \t]+)[^\s*]/m.exec(source)?.[1] ?? "  ";

const indentAt = (source: string, position: number): string =>
  /^[ \t]*/.exec(source.slice(source.lastIndexOf("\n", position - 1) + 1))![0];

/**
 * Adds an item to the end of an object or array and leaves everything else as it is. An item with
 * several lines is a function that gets the indentation. `trailingComma` is for a list that is empty.
 */
export function append(
  source: string,
  list: t.ObjectExpression | t.ArrayExpression,
  item: string | ((indent: string) => string),
  trailingComma: boolean,
): Edit[] {
  const eol = eolOf(source);
  const items = list.type === "ObjectExpression" ? list.properties : list.elements;
  const [first, last] = [items[0], items.at(-1)];
  const start = list.start! + 1;
  const content = source.slice(start, list.end! - 1);
  const base = indentAt(source, list.start!);
  const text = (indent: string) => (typeof item === "string" ? item : item(indent));

  if (first && last && !source.slice(start, first.start!).includes("\n")) {
    return [{ at: last.end!, text: `, ${text(base)}` }];
  }
  // After the last comment.
  const at = start + content.trimEnd().length;
  if (first && last) {
    const indent = indentAt(source, first.start!);
    const hasComma = list.extra?.trailingComma !== undefined;
    return [
      ...(hasComma ? [] : [{ at: last.end!, text: "," }]),
      { at, text: `${eol}${indent}${text(indent)}${hasComma ? "," : ""}` },
    ];
  }
  if (!content.trim() && !content.includes("\n") && typeof item === "string") return [{ at: start, text: ` ${item}${content ? "" : " "}` }];
  const indent = base + stepOf(source);
  const closing = source.slice(at, list.end! - 1).includes("\n") ? "" : `${eol}${base}`;
  return [{ at, text: `${eol}${indent}${text(indent)}${trailingComma ? "," : ""}${closing}` }];
}

/** The last one counts if a key is there twice. */
export function findProperty(object: t.ObjectExpression, name: string): t.ObjectProperty | t.ObjectMethod | undefined {
  return object.properties.findLast(
    (property): property is t.ObjectProperty | t.ObjectMethod =>
      property.type !== "SpreadElement" &&
      !property.computed &&
      (t.isIdentifier(property.key, { name }) || t.isStringLiteral(property.key, { value: name })),
  );
}

/** Parses JSON with comments and trailing commas. Undefined if it is not an object. */
export function parseJsonc(source: string): t.ObjectExpression | undefined {
  try {
    // A byte order mark is not valid in JavaScript here. The positions stay the same.
    const node = parseExpression(source.replace(/^\uFEFF/, " "));
    return node.type === "ObjectExpression" ? node : undefined;
  } catch {
    return undefined;
  }
}
