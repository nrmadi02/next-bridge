import { Suspense } from "react";
import { api } from "@/lib/api.server";
import { RenameProduct } from "./rename-product";

async function Rename() {
  return <RenameProduct product={await api.products.getById("1")} />;
}

export default function Page() {
  return (
    <Suspense>
      <Rename />
    </Suspense>
  );
}
