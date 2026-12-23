import { notFound } from "next/navigation";
import { Suspense } from "react";
import { runInAction } from "./actions";
import { runJob } from "./run";

type Props = { searchParams: Promise<{ id?: string }> };

/** Runs a call of a test while it renders, or in the action of the form, which also works without JavaScript. */
export default function CasesPage(props: Props) {
  return (
    <Suspense>
      <Cases {...props} />
    </Suspense>
  );
}

async function Cases({ searchParams }: Props) {
  const { id } = await searchParams;
  if (!process.env.DEMO_CASES_DIR) notFound();
  if (id) await runJob(id);
  return (
    <form action={runInAction}>
      <input name="id" />
      <button>Run</button>
    </form>
  );
}
