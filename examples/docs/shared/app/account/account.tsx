"use client";

import { useState } from "react";
import { api } from "@/lib/api.renew";

export function Account() {
  const [results, setResults] = useState("");

  async function callAll() {
    setResults("");
    const all = await Promise.all([
      api.account.current.safe(),
      api.account.update.safe({ body: { note: "first" } }),
      api.account.current.safe(),
      api.account.update.safe({ body: { note: "second" } }),
      api.account.current.safe(),
    ]);
    setResults(all.map((result) => (result.ok ? `${result.data.user}${result.data.note}` : result.error.code)).join(" "));
  }

  async function logout() {
    await api.auth.logout();
    location.assign("/account/login");
  }

  return (
    <>
      <button onClick={callAll}>Call</button>
      <button onClick={logout}>Log out</button>
      <a href={api.account.export.download.url()}>Download</a>
      <p data-testid="results">{results}</p>
    </>
  );
}
