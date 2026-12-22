"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api.client";
import type { Runtime } from "@/lib/calls";

export function Chat({ runtime }: { runtime: Runtime }) {
  const [prompt, setPrompt] = useState("Hello from a stream");
  const [answer, setAnswer] = useState("");
  const [status, setStatus] = useState("ready");
  const running = useRef<AbortController>(null);

  // Leaving the page stops the stream, and with it the handler on the server.
  useEffect(() => () => running.current?.abort(), []);

  async function send() {
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    setAnswer("");
    setStatus("running");
    const { send } = api[runtime].chat;
    try {
      for await (const chunk of send.stream({ body: { prompt } }, { signal: controller.signal })) {
        setAnswer((text) => `${text} ${chunk.text}`.trim());
      }
      setStatus("done");
    } catch (error) {
      if (running.current !== controller) return; // a newer stream has started
      if (controller.signal.aborted) setStatus("stopped");
      else if (send.isError(error, "CONTENT_FILTERED")) setStatus(`filtered: ${error.data.word}`);
      else setStatus("failed");
    }
  }

  return (
    <section data-testid={runtime}>
      <h2>{runtime}</h2>
      <input aria-label="Prompt" value={prompt} onChange={(event) => setPrompt(event.target.value)} />
      <button onClick={send}>Send</button>
      <button onClick={() => running.current?.abort()}>Stop</button>
      <p data-testid="answer">{answer}</p>
      <p data-testid="status">{status}</p>
    </section>
  );
}
