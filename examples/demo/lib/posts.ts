import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { defineError, ErrNotFound } from "next-go-bridge/server";

// The TypeScript twin of internal/posts.

export type Post = {
  id: string;
  title: string;
  status: "draft" | "published";
  tags: string[];
  note: string | null;
  version: number;
  locked: boolean;
  createdAt: Date;
  editedAt?: Date;
};

export const ErrLocked = defineError("POST_LOCKED", 423);
export const ErrVersionConflict = defineError<{ current: number }>()("VERSION_CONFLICT", 409);

const folder = () => join(/* turbopackIgnore: true */ process.cwd(), process.env.DEMO_DATA_DIR || ".data", "ts");

/** Returns the folder with the posts. The first call fills it from data/posts.json. */
async function open(): Promise<string> {
  const dir = folder();
  if (await exists(dir)) return dir;
  const seed = await readFile(join(/* turbopackIgnore: true */ process.cwd(), "data/posts.json"), "utf8");
  await mkdir(dirname(dir), { recursive: true });
  const temporary = await mkdtemp(join(dirname(dir), "seed-"));
  try {
    for (const post of JSON.parse(seed)) await write(temporary, post);
    await rename(temporary, dir);
  } catch (error) {
    // The rename fails if another request was faster, which is fine.
    if (!(await exists(dir))) throw error;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  return dir;
}

const exists = (path: string) => stat(path).then(() => true, () => false);

async function write(dir: string, post: Post): Promise<void> {
  const file = join(dir, `${post.id}.json`);
  const temporary = `${file}.${randomUUID()}`;
  await writeFile(temporary, JSON.stringify(post));
  await rename(temporary, file);
}

/** Returns `undefined` if there is no such file. */
async function read(file: string): Promise<Post | undefined> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const { createdAt, editedAt, ...post } = JSON.parse(text);
  return { ...post, createdAt: new Date(createdAt), ...(editedAt && { editedAt: new Date(editedAt) }) };
}

/** All posts, oldest first. */
export async function listPosts(): Promise<Post[]> {
  const dir = await open();
  const files = (await readdir(dir)).filter((name) => name.endsWith(".json"));
  const posts = await Promise.all(files.map((name) => read(join(dir, name))));
  return posts
    .filter((post) => post !== undefined)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}

/** Throws NOT_FOUND if there is no such post. The ID must be validated. */
export async function getPost(id: string): Promise<Post> {
  const post = await read(join(await open(), `${id}.json`));
  if (!post) throw ErrNotFound.new(`There is no post ${id}`);
  return post;
}

export async function savePost(post: Post): Promise<void> {
  await write(await open(), post);
}

export async function removePost(id: string): Promise<void> {
  await getPost(id);
  await rm(join(folder(), `${id}.json`));
}
