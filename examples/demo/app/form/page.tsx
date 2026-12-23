import { PostForm } from "./post-form";

export default function FormPage() {
  return (
    <main>
      <h1>Validation in a Client Component</h1>
      <PostForm runtime="go" />
      <PostForm runtime="ts" />
    </main>
  );
}
