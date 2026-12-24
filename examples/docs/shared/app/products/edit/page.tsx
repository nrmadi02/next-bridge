import { Suspense } from "react";
import { api } from "@/lib/api.server";
import { EditProduct } from "./edit-product";

async function Editor() {
  return <EditProduct product={await api.products.getById("1")} />;
}

export default function Page() {
  return (
    <Suspense>
      <Editor />
    </Suspense>
  );
}
