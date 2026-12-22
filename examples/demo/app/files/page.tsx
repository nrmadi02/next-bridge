import { Files } from "./files";

export default function FilesPage() {
  return (
    <main>
      <h1>Files in a Client Component</h1>
      <Files runtime="go" />
      <Files runtime="ts" />
    </main>
  );
}
