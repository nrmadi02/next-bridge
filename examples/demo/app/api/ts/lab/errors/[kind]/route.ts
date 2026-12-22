import {
  defineError,
  defineHandler,
  ErrBadRequest,
  ErrConflict,
  ErrForbidden,
  ErrNotFound,
  ErrTooManyRequests,
  ErrUnauthorized,
} from "next-go-bridge/server";
import { z } from "zod";

const ErrStock = defineError<{ available: number; warehouses: string[] }>()("OUT_OF_STOCK", 409);
const ErrTeapot = defineError("TEAPOT", 418);
const ErrUnregistered = defineError("UNREGISTERED", 409);

export const GET = defineHandler({
  params: z.object({ kind: z.string() }),
  errors: [ErrStock, ErrTeapot],
  handler: function fail({ params: { kind }, res }) {
    switch (kind) {
      case "bad-request":
        throw ErrBadRequest.new("bad request");
      case "unauthorized":
        throw ErrUnauthorized.new("unauthorized");
      case "forbidden":
        throw ErrForbidden.new("forbidden");
      case "not-found":
        throw ErrNotFound.new("not found");
      case "conflict":
        throw ErrConflict.new("conflict");
      case "too-many-requests":
        throw ErrTooManyRequests.new("too many requests");
      case "domain-with-data":
        throw ErrStock.new({ available: 2, warehouses: [] }, "Only 2 left");
      case "domain-without-data":
        throw ErrTeapot.new("I am a teapot");
      case "unregistered":
        throw ErrUnregistered.new("secret detail");
      case "ordinary":
        throw new Error("secret detail");
      case "panic":
        throw "secret detail";
      case "after-headers":
        res.status(201);
        res.headers.set("X-Demo", "lost");
        res.setCookie("lost", "1");
        throw ErrConflict.new("conflict");
    }
    return { kind };
  },
});
