import { defineHandler } from "next-go-bridge/server";
import { z } from "zod";

// #region descriptions
type Book = {
  id: string;
  title: string;
  /** In cents. */
  price: number;
};

/** Finds a book that is for sale. */
export const GET = defineHandler({
  params: z.object({
    /** The ISBN, without dashes. */
    id: z.string().length(13),
  }),
  handler: async function getById({ params }): Promise<Book> {
    return { id: params.id, title: `Book ${params.id}`, price: 1999 };
  },
});
// #endregion
