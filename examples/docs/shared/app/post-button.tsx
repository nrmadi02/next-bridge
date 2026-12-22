"use client";

import { useState } from "react";
import { api } from "@/lib/api.client";

export function PostButton() {
  const [title, setTitle] = useState("Load");

  async function load() {
    const post = await api.posts.getById("42");
    setTitle(post.title);
  }

  return <button onClick={load}>{title}</button>;
}
