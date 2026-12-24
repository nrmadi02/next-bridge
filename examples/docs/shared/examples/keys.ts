import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { type InferOutput, isTemporaryError } from "next-go-bridge/client";
import { api } from "@/lib/api.client";

export function keys() {
  // #region keys
  api.posts.list.queryKey({ tags: ["go"], limit: 10 }); // ["posts.list", { tags: ["go"], limit: 10 }]
  api.posts.getById.queryKey("42"); // ["posts.getById", { id: "42" }]
  api.posts.list.queryKey(); // ["posts.list"]
  // #endregion
  return [
    api.posts.list.queryKey({ tags: ["go"], limit: 10 }),
    api.posts.getById.queryKey("42"),
    api.posts.list.queryKey(),
    api.posts.getById.swr("42")[0],
    api.posts.update.mutationOptions().mutationKey,
  ];
}

export async function cached() {
  const queryClient = new QueryClient();
  // #region cached
  const options = api.posts.getById.queryOptions("42");
  await queryClient.prefetchQuery(options);
  const post = queryClient.getQueryData<InferOutput<typeof api.posts.getById>>(options.queryKey);
  // #endregion
  return post?.title;
}

/** How often React Query runs a query with a wrong input, by default and with `isTemporaryError`. */
export function attempts() {
  const count = (retry: { retry?: (failures: number, error: Error) => boolean }) =>
    new Promise<number>((resolve) => {
      let runs = 0;
      const { queryKey, queryFn } = api.notes.list.queryOptions({ search: "x".repeat(101) });
      const observer = new QueryObserver(new QueryClient(), {
        queryKey,
        queryFn: (context) => {
          runs++;
          return queryFn(context);
        },
        retryDelay: 1,
        ...retry,
      });
      const stop = observer.subscribe(({ isError }) => {
        if (!isError) return;
        stop();
        resolve(runs);
      });
    });
  return Promise.all([count({}), count({ retry: (failures, error) => failures < 3 && isTemporaryError(error) })]);
}
