import { defineFile } from "next-go-bridge/server";
import { generate } from "@/lib/files";

export const GET = defineFile({
  /** Always sends the same file and reads nothing from the request. */
  handler: function fixed() {
    return { filename: "fixed é.bin", body: generate(100_000) };
  },
});
