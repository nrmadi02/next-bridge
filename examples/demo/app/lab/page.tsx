"use client";

import { useEffect } from "react";
import { api } from "@/lib/api.client";
import { readTicksInAction } from "../actions/actions";

declare global {
  interface Window {
    demo?: { api: typeof api; readTicksInAction: typeof readTicksInAction };
  }
}

/** Gives the browser tests the client as it is bundled for a Client Component. */
export default function LabPage() {
  useEffect(() => {
    window.demo = { api, readTicksInAction };
  }, []);
  return <h1>Lab</h1>;
}
