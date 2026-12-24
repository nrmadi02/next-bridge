import { defineHandler } from "next-go-bridge/server";

// Guards that are written wrongly: they find no user, but throw no error. The types reject both, so `never`
// stands for a guard without types.

const findUser = async () => null;
const isLoggedIn = async () => false;

export const POST = defineHandler({
  before: findUser as never,
  handler: function withNil() {},
});

export const DELETE = defineHandler({
  before: isLoggedIn as never,
  handler: function withFalse() {},
});
