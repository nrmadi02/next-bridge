import { Suspense } from "react";
import { api } from "@/lib/api.server";
import { PostEditor } from "./post-editor";

async function Editor() {
  return <PostEditor post={await api.posts.getById("1")} />;
}

export default function Page() {
  return (
    <Suspense>
      <Editor />
    </Suspense>
  );
}
