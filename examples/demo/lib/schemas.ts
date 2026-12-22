import { z } from "zod";

/** The same rule as `validate:"uuid"` in Go: lowercase only, any version. */
export const uuid = z.string().regex(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, "must be a lowercase UUID");

/** Length in code points, as in Go. `z.string().min(3)` counts UTF-16 units, so "😀😀" would pass. */
export const text = (min: number, max: number) =>
  z.string().refine((value) => {
    const length = [...value].length;
    return length >= min && length <= max;
  }, `must have ${min} to ${max} characters`);

/** A boolean in a query. `z.coerce.boolean()` would turn "false" into true. */
export const queryBoolean = z
  .custom<boolean>((value) => value === "true" || value === "false", "must be true or false")
  .transform((value) => String(value) === "true");

/** A file in a form. Callers may also pass a `Blob`, which `FormData` turns into a `File`, as for an endpoint in Go. */
export const file = z
  .custom<File | Blob>((value) => value instanceof File, "must be a file")
  .transform((value) => value as File);
