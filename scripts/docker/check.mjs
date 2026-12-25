// Every check has a name, and all of them run, also after one has failed.
let failed = 0;

export async function check(name, action) {
  const started = Date.now();
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(reject, 60_000, new Error("no result after 60 s"));
  });
  try {
    await Promise.race([action(), late]);
    console.log(`  ok      ${name} (${Date.now() - started} ms)`);
  } catch (error) {
    failed++;
    console.log(`  FAILED  ${name} (${Date.now() - started} ms)\n${String(error?.stack ?? error).replace(/^/gm, "          ")}`);
    if (error?.cause) console.log(`          cause: ${error.cause.stack ?? error.cause}`);
  } finally {
    clearTimeout(timer);
  }
}

export function finish() {
  console.log(failed ? `  ${failed} checks failed` : "  all checks passed");
  process.exit(failed ? 1 : 0);
}
