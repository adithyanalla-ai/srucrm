import { authed, handler, ApiError } from "@/lib/server/api";
import { resendMirror } from "@/lib/server/mirror";

export const dynamic = "force-dynamic";
/** Administrator-only: deliberately resend one submission's Formspree copy (e.g. after an AMBIGUOUS timeout, once the Formspree inbox and spam folder were checked). */
export const POST = handler(async (_req, { params }) => {
  const { id } = await params; await authed("ADMIN");
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(id)) throw new ApiError(422, "Invalid submission id.");
  const o = await resendMirror(id);
  if (!o) throw new ApiError(404, "The stored submission was not found.");
  return { status: o.status, error_class: o.error_class ?? null };
});
