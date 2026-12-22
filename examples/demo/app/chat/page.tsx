import { Chat } from "./chat";

export default function ChatPage() {
  return (
    <main>
      <h1>Stream in a Client Component</h1>
      <Chat runtime="go" />
      <Chat runtime="ts" />
    </main>
  );
}
