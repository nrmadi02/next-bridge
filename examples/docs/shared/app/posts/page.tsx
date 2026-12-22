import { Suspense } from "react";
import { api } from "@/lib/api.server";

async function Post() {
  const post = await api.posts.getById("42");
  return <h1>{post.title}</h1>;
}

export default function Page() {
  return (
    <Suspense>
      <Post />
    </Suspense>
  );
}
