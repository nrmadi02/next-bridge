const messages: Record<string, string | undefined> = {
  "body.name": "Use 3 to 60 characters",
  "body.code": "Start the code with P-",
  "body.price": "Enter a whole number, at least 1",
  "body.stock": "Enter a whole number, or nothing",
  "body.tags": "Use at most 3 tags",
  "body.tags.*": "Use at least 2 characters",
  // The rule across fields. Its path is "" in Go, and "body" in TypeScript.
  "": "Enter a stock, or keep the product as a draft",
  body: "Enter a stock, or keep the product as a draft",
};

/** The text for an issue. `undefined` keeps the original one. */
export function messageOf({ path }: { path: string }) {
  return messages[path.replace(/\.\d+(?=\.|$)/g, ".*")];
}

/** Whether the forms show a problem with this value next to an input. They show the others at the end. */
export function hasInput(path: string) {
  return /^body\.(name|code|price|stock|tags)(\.|$)/.test(path);
}
