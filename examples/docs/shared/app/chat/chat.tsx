"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api.client";

export function Chat() {
  const [prompt, setPrompt] = useState("Tell me a story");
  const [answer, setAnswer] = useState("");
  const [status, setStatus] = useState("ready");
  const running = useRef<AbortController>(null);

  // Stop the stream when the component is removed from the page.
  useEffect(() => () => running.current?.abort(), []);

  async function send() {
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    setAnswer("");
    setStatus("running");
    try {
      for await (const chunk of api.chat.send.stream({ body: { prompt } }, { signal: controller.signal })) {
        setAnswer((text) => `${text} ${chunk.text}`.trim());
      }
      setStatus("done");
    } catch (error) {
      if (running.current !== controller) return; // a newer stream has started
      if (controller.signal.aborted) setStatus("stopped");
      else if (api.chat.send.isError(error, "CONTENT_FILTERED")) setStatus(`filtered: ${error.data.word}`);
      else setStatus("failed");
    }
  }

  return (
    <section>
      <input aria-label="Prompt" value={prompt} onChange={(event) => setPrompt(event.target.value)} />
      <button onClick={send}>Send</button>
      <button onClick={() => running.current?.abort()}>Stop</button>
      <p data-testid="answer">{answer}</p>
      <p data-testid="status">{status}</p>
    </section>
  );
}
