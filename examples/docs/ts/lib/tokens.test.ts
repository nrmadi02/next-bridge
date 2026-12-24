import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { endLogin, findUser, lifetimes, renewTokens, startLogin, store } from "./tokens";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const start = () => startLogin({ name: "ann", role: "member" });
const wait = (seconds: number) => vi.advanceTimersByTime(seconds * 1000);
const works = async (access: string) => (await findUser(access))?.name === "ann";

test("the lifetimes", async () => {
  const first = await start();
  wait(lifetimes.access - 1);
  expect(await works(first.access)).toBe(true);
  wait(1);
  expect(await works(first.access)).toBe(false);
  // A refresh does not make the login longer.
  wait(lifetimes.login - lifetimes.access - 60);
  const second = (await renewTokens(first.refresh))!;
  expect([await works(second.access), second.loginLifetime]).toEqual([true, 60]);
  wait(60);
  expect([await renewTokens(second.refresh), await works(second.access)]).toEqual([undefined, false]);
});

test("a token that is used again after the grace period ends the login", async () => {
  const [first, other] = [await start(), await start()];
  const second = (await renewTokens(first.refresh))!;
  wait(lifetimes.grace);
  const third = (await renewTokens(first.refresh))!;
  expect([await works(second.access), await works(third.access)]).toEqual([true, true]);
  wait(1);
  expect(await renewTokens(first.refresh)).toBeUndefined();
  expect([await renewTokens(third.refresh), await works(second.access), await works(third.access)]).toEqual([undefined, false, false]);
  expect(await renewTokens(other.refresh)).toBeDefined();
});

test("so does a second token of the same age", async () => {
  const first = await start();
  const mine = (await renewTokens(first.refresh))!;
  const stolen = (await renewTokens(first.refresh))!;
  wait(3600);
  const next = (await renewTokens(mine.refresh))!;
  wait(3600);
  expect([await renewTokens(stolen.refresh), await renewTokens(next.refresh)]).toEqual([undefined, undefined]);
});

test("a logout ends all tokens of the login", async () => {
  const [first, other] = [await start(), await start()];
  const second = (await renewTokens(first.refresh))!;
  await endLogin(first.refresh); // also with a token that was replaced
  expect([await renewTokens(second.refresh), await works(first.access), await works(second.access)]).toEqual([undefined, false, false]);
  await endLogin("unknown");
  expect(await works(other.access)).toBe(true);
  expect(await renewTokens("")).toBeUndefined();
});

test("the tokens themselves are not stored", async () => {
  const { access, refresh } = await start();
  const stored = JSON.stringify([...store.logins, ...store.access, ...store.refresh]);
  expect(stored).toContain("ann");
  expect(stored).not.toContain(access);
  expect(stored).not.toContain(refresh);
});
