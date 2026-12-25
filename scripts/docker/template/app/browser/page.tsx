"use client";

import { useEffect } from "react";
import { api } from "@/lib/api.client";

/** Gives the client to scripts/docker/browser.mjs. */
export default function Page() {
  useEffect(() => {
    Object.assign(window, { api });
  }, []);
  return <p>The client is in window.api</p>;
}
