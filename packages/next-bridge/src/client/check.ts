import type { OpMeta, TsCheck, Validators } from "../codegen/ir";
import { issuesOf, type Validated, validate, validateFields } from "../schema";
import { BridgeError, type BuiltInErrors, type ValidationIssue } from "./errors";
import type { BridgeRequest } from "./request";
import { checkGo, type Wire, wireForm } from "./validate";

export type InputError = BridgeError<"VALIDATION_ERROR", BuiltInErrors["VALIDATION_ERROR"]>;

/** Returns the error that the server would send for this request, if the browser can tell. */
export type Check = (op: OpMeta, request: BridgeRequest) => Promise<InputError | undefined>;

export function createCheck({ types, operations }: Validators): Check {
  return async (op, { params, query, body }) => {
    // On a route with path parameters, Next loses values of a query that has a name like "__proto__" or one of its
    // own. What is left can be valid, so only the server can decide.
    if ([...query.keys()].some((name) => name in {} || /^(nxt[PI]|nextInternalLocale$)/.test(name))) return undefined;
    const check = operations[op.id];
    const wire: Wire = {
      params,
      query,
      form: body instanceof FormData ? wireForm(body) : [],
      body: typeof body === "string" ? body : undefined,
    };
    let issues: ValidationIssue[] = [];
    if (check?.runtime === "go") {
      // Go cannot tell an empty parameter from a missing one.
      const present = Object.entries(params).filter(([, value]) => String(value) !== "");
      issues = checkGo(check, types, { ...wire, params: Object.fromEntries(present) });
    } else if (check?.runtime === "ts") {
      issues = await checkTs(check, wire);
    }
    if (issues.length === 0) return undefined;
    return new BridgeError("VALIDATION_ERROR", "The input is not valid", {
      status: undefined,
      data: { issues },
      operation: op.id,
    });
  };
}

async function checkTs(check: TsCheck, wire: Wire): Promise<ValidationIssue[]> {
  const { params, query, body, form, arrays = [] } = check;
  return issuesOf(
    await Promise.all([
      params && attempt(() => validate(params, wire.params, "")),
      query && attempt(() => validateFields(query, wire.query, arrays)),
      body && attempt(() => validate(body, wire.body && JSON.parse(wire.body), "body")),
      form && attempt(() => validateFields(form, wire.form.map(withoutBom), arrays)),
    ]),
  );
}

/** A schema that fails in the browser may work on the server, so only the server can decide. */
async function attempt(run: () => Promise<Validated>): Promise<Validated | undefined> {
  try {
    return await run();
  } catch {
    return undefined;
  }
}

/** The form parser of Node removes a byte order mark from the beginning of every text. */
function withoutBom([name, value]: Wire["form"][number]): [string, string | File] {
  const strip = (text: string) => text.replace(/^\ufeff/, "");
  if (typeof value !== "string") {
    const filename = strip(value.name);
    return [strip(name), filename === value.name ? value : new File([value], filename, { type: value.type })];
  }
  // Some versions of Node remove a second one.
  if (value.startsWith("\ufeff\ufeff")) throw new Error("not known");
  return [strip(name), strip(value)];
}
