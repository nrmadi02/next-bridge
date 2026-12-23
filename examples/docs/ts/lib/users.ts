import { createHash, timingSafeEqual } from "node:crypto";

export type User = { name: string; role: "member" | "admin" };

const users: User[] = [
  { name: "ann", role: "member" },
  { name: "bob", role: "member" },
  { name: "eve", role: "admin" },
];

const digest = (text: string) => createHash("sha256").update(text).digest();

/** Only for this example. A real app stores a hash that was made for passwords, such as the one of bcrypt. */
export async function checkPassword(name: string, password: string): Promise<User | undefined> {
  const user = users.find((user) => user.name === name);
  return user && timingSafeEqual(digest(password), digest(`example-${name}`)) ? user : undefined;
}
