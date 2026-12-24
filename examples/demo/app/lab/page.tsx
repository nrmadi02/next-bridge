"use client";

import { type ClientOptions, createClient } from "next-go-bridge/client";
import { useEffect } from "react";
import { manifest } from "@/.next-bridge/generated/manifest.client";
import { validators } from "@/.next-bridge/generated/manifest.validators";
import { api } from "@/lib/api.client";
import { runCalls } from "@/lib/calls";
import { readTicksInAction } from "../actions/actions";

declare global {
  interface Window {
    demo?: {
      api: typeof api;
      unchecked: typeof unchecked;
      withFetch: typeof withFetch;
      runCalls: typeof runCalls;
      readTicksInAction: typeof readTicksInAction;
    };
  }
}

/** Has no validators, so an invalid input reaches the server. */
const unchecked = createClient(manifest);
/** Sends its requests with the given function. */
const withFetch = (fetch: ClientOptions["fetch"]) => createClient(manifest, { validators, fetch });

/** Gives the browser tests the client as it is bundled for a Client Component. */
export default function LabPage() {
  useEffect(() => {
    window.demo = { api, unchecked, withFetch, runCalls, readTicksInAction };
  }, []);
  return <h1>Lab</h1>;
}
