import { api } from "@/lib/api.client";

export async function read() {
  let answer = "";
  // #region read
  for await (const chunk of api.chat.send.stream({ body: { prompt: "Tell me a story" } })) {
    answer += `${chunk.text} `;
  }
  // #endregion
  return answer;
}

export async function leave() {
  let first = "";
  // #region leave
  for await (const chunk of api.chat.send.stream({ body: { prompt: "Tell me a story" } })) {
    first = chunk.text;
    break; // closes the connection, and the handler on the server stops
  }
  // #endregion
  return first;
}

export async function errors(prompt: string) {
  // #region errors
  const words: string[] = [];
  try {
    for await (const chunk of api.chat.send.stream({ body: { prompt } })) {
      words.push(chunk.text);
    }
    return { words, end: "complete" };
  } catch (error) {
    if (api.chat.send.isError(error, "CONTENT_FILTERED")) {
      // status is 422 before the first chunk, and 200 after it
      return { words, end: `filtered: ${error.data.word}`, status: error.status };
    }
    if (api.chat.send.isError(error, "STREAM_TRUNCATED")) {
      return { words, end: "the connection was lost" };
    }
    throw error;
  }
  // #endregion
}

export async function again() {
  const stream = api.chat.send.stream({ body: { prompt: "once" } });
  for await (const _ of stream);
  try {
    for await (const _ of stream);
    return "no error";
  } catch (error) {
    return (error as Error).name;
  }
}
