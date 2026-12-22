"use client";

import { useState } from "react";
import { Chat } from "./chat";

export default function Page() {
  const [open, setOpen] = useState(true);
  return (
    <main>
      <button onClick={() => setOpen(!open)}>{open ? "Close" : "Open"}</button>
      {open && <Chat />}
    </main>
  );
}
