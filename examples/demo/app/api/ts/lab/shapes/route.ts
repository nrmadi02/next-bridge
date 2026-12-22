import { defineHandler } from "next-go-bridge/server";

type Node = { name: string; children: Node[] };

type Shapes = {
  nilSlice: string[];
  nilMap: Record<string, number>;
  nilBytes: string;
  bytes: string;
  nullPointer: string | null;
  pointer: string | null;
  omittedPointer?: string;
  omittedText?: string;
  omittedSlice?: string[];
  zeroText: string;
  zeroNumber: number;
  tree: Node;
  unicode: string;
  large: number;
  small: number;
  quoted: string;
};

export const GET = defineHandler({
  handler: function get(): Shapes {
    return {
      nilSlice: [],
      nilMap: {},
      nilBytes: "",
      bytes: Buffer.from("hi?>").toString("base64"),
      nullPointer: null,
      pointer: "",
      omittedPointer: undefined,
      omittedText: undefined,
      omittedSlice: undefined,
      zeroText: "",
      zeroNumber: 0,
      tree: { name: "root", children: [{ name: "leaf", children: [] }] },
      unicode: "<b>&amp; ✓ é 😀 \u2028 \0",
      large: 1e21,
      small: 0.1,
      quoted: String(9007199254740993n),
    };
  },
});
