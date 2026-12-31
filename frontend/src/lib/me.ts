import useSWR from "swr";
import { fetcher } from "./api";
import type { User } from "./types";

/** The person who is signed in. The server decides what they may do (backend lib/access.ts); this only hides what won't work. */
export function useMe() {
  const { data } = useSWR<{ user: User }>("/auth/me", fetcher, { shouldRetryOnError: false });
  return { me: data?.user, admin: data?.user.role === "admin" };
}
