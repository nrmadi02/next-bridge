"use server";

import { runJob } from "./run";

export async function runInAction(form: FormData): Promise<void> {
  await runJob(String(form.get("id")));
}
