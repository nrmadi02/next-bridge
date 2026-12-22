"use client";

import { useState } from "react";
import { api } from "@/lib/api.client";

export default function Page() {
  const [names, setNames] = useState("");

  async function load() {
    const [go, ts] = await Promise.all([api.go.people.getById("a b"), api.ts.people.getById("a b")]);
    setNames(`${go.name}, ${ts.name}`);
  }

  return <button onClick={load}>{names || "Load"}</button>;
}
