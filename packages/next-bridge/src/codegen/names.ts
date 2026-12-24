// Names of types that come from several files or packages, for types.d.ts and the OpenAPI document.

/** A type that needs a name. Each of its versions gets the same name with another suffix. */
export type NameEntry = {
  base: string;
  /** Of its file or package, in PascalCase. */
  folders: string[];
  versions: { key: string; suffix: string }[];
};

/**
 * `Post`, or `BlogPost` with as many folders as needed if several types are called `Post`. Returns the names
 * by the keys of the versions. The order of the entries only matters for types that nothing else tells apart.
 */
export function assignNames(entries: NameEntry[], takenNames: string[]): Map<string, string> {
  const depths = new Map(entries.map((entry) => [entry, 0]));
  const prefixed = (entry: NameEntry) => {
    const depth = depths.get(entry)!;
    return (depth > 0 ? entry.folders.slice(-depth).join("") : "").concat(entry.base).replace(/^(?=\p{Nd})/u, "_");
  };

  for (let changed = true; changed; ) {
    changed = false;
    const owners = new Map<string, Set<NameEntry>>(takenNames.map((name) => [name, new Set()]));
    for (const entry of entries) {
      for (const { suffix } of entry.versions) {
        const name = prefixed(entry) + suffix;
        owners.set(name, (owners.get(name) ?? new Set()).add(entry));
      }
    }
    const colliding = [...owners].filter(([name, group]) => group.size > 1 || takenNames.includes(name));
    for (const entry of new Set(colliding.flatMap(([, group]) => [...group]))) {
      const depth = depths.get(entry)!;
      if (depth === entry.folders.length) continue;
      depths.set(entry, depth + 1);
      changed = true;
    }
  }

  // What still collides are types of one folder, such as "post" and "Post".
  const names = new Map<string, string>();
  const taken = new Set(takenNames);
  for (const entry of entries) {
    const name = prefixed(entry);
    let number = "";
    while (entry.versions.some(({ suffix }) => taken.has(name + number + suffix))) number = String(Number(number || 1) + 1);
    for (const { key, suffix } of entry.versions) {
      taken.add(name + number + suffix);
      names.set(key, name + number + suffix);
    }
  }
  return names;
}

/** Uppercasing also avoids names that TypeScript reserves, such as "number" and "delete". */
export const pascalCase = (text: string) =>
  text.replace(/[^\p{L}\p{Nd}_]*([\p{L}\p{Nd}_]?)([\p{L}\p{Nd}_]*)/gu, (_, first: string, rest: string) => {
    return first.toUpperCase() + rest;
  });
