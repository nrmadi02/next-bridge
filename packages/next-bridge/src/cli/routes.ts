import { listOperations, type Operation } from "../codegen/index";
import { checkFolder, printDiagnostics } from "./gen";

/**
 * Prints all operations, as a table or as JSON. It does not load next.config, which could print
 * something too, so that stdout only has the result. Returns false if the scanned code has errors.
 */
export async function routes(root: string, { json }: { json: boolean }): Promise<boolean> {
  checkFolder(root);
  const { operations, diagnostics } = await listOperations(root);
  if (!printDiagnostics(diagnostics)) {
    console.error("next-bridge: the operations are not listed because of the errors above.");
    return false;
  }
  if (json) console.log(JSON.stringify(operations, null, 2));
  else console.log(operations.length > 0 ? table(operations) : "No operations found.");
  return true;
}

function table(operations: Operation[]): string {
  const rows = [
    ["METHOD", "PATH", "OPERATION", "RUNTIME", "KIND", "GUARD", "SOURCE"],
    ...operations.map(({ method, path, operation, runtime, kind, guard, file, line }) => [
      ...[method, path, operation, runtime, kind],
      ...[guard ?? "-", `${file}:${line}`],
    ]),
  ];
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => row[column]!.length)));
  return rows.map((row) => row.map((cell, column) => cell.padEnd(widths[column]!)).join("  ").trimEnd()).join("\n");
}
