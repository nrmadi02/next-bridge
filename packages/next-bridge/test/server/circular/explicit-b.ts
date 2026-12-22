import { defineHandler } from "../../../src/server/index";
import { api } from "./api";

export const GET = defineHandler({
  handler: async function inferred() {
    return { from: "b", a: await api.a.explicit() };
  },
});
