import { QueryClient } from "@tanstack/react-query";

/** The single TanStack Query client, shared by the router context and React tree. */
export const queryClient = new QueryClient();
