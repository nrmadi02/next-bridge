import { Suspense } from "react";
import { requireLogin } from "@/lib/require-login";
import { Swagger } from "./swagger";

async function Reference() {
  await requireLogin();
  return <Swagger />;
}

export default function Page() {
  return (
    <Suspense>
      <Reference />
    </Suspense>
  );
}
