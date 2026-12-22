export type Post = {
  id: string;
  title: string;
  status: "draft" | "published";
  author: { id: string; name: string } | null;
  tags: string[];
  createdAt: Date;
  publishedAt?: Date;
};
