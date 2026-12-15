import { createServerClient } from "@supabase/ssr";
type CookieToSet = { name: string; value: string; options?: Record<string, any> };
import { cookies } from "next/headers";

/** Server client bound to the signed-in user's cookies (RLS applies). Use for everything done ON BEHALF of a user. */
export async function supabaseServer() {
  const store = await cookies();
  return createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list: CookieToSet[]) => {
        try { list.forEach(({ name, value, options }) => store.set(name, value, options)); } catch { /* called from a Server Component: middleware refreshes the session */ }
      },
    },
  });
}
