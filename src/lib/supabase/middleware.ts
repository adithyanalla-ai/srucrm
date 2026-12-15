import { createServerClient } from "@supabase/ssr";
type CookieToSet = { name: string; value: string; options?: Record<string, any> };
import { NextResponse, type NextRequest } from "next/server";

const PUBLIC = ["/login", "/forgot-password", "/reset-password", "/auth/callback", "/api/webhooks", "/api/leads/website", "/api/cron", "/api/health"];

export async function updateSession(req: NextRequest) {
  let res = NextResponse.next({ request: req });
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const isPublic = PUBLIC.some((p) => req.nextUrl.pathname.startsWith(p));
  if (!url || !key) {
    // Misconfigured deployment: fail closed for protected routes.
    if (isPublic) return res;
    return NextResponse.redirect(new URL("/login?error=config", req.url));
  }
  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => req.cookies.getAll(),
      setAll: (list: CookieToSet[]) => {
        list.forEach(({ name, value }) => req.cookies.set(name, value));
        res = NextResponse.next({ request: req });
        list.forEach(({ name, value, options }) => res.cookies.set(name, value, options));
      },
    },
  });
  const { data: { user } } = await supabase.auth.getUser();   // validates the JWT with Supabase Auth (not just the cookie)
  if (!user && !isPublic) {
    const to = new URL("/login", req.url);
    to.searchParams.set("next", req.nextUrl.pathname);
    return NextResponse.redirect(to);
  }
  return res;
}
