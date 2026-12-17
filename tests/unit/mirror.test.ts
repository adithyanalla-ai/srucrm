import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { classifyFormspree, formspreeEndpoint, FORMSPREE_DEFAULT } from "@/lib/server/mirror";

describe("Formspree answer classification (a 2xx is only 'delivered' when the body agrees)", () => {
  it("delivered", () => expect(classifyFormspree(200, { ok: true, next: "x" })).toEqual({ status: "DELIVERED", http_status: 200 }));
  it("a 200 whose body reports errors is a failure, not a success", () => {
    expect(classifyFormspree(200, { ok: false })).toMatchObject({ status: "FAILED", error_class: "rejected" });
    expect(classifyFormspree(200, { errors: [{ message: "x" }] })).toMatchObject({ status: "FAILED" });
  });
  it("definite failures are classified without keeping any response text", () => {
    expect(classifyFormspree(403, { error: "domain" })).toMatchObject({ status: "FAILED", error_class: "forbidden" });
    expect(classifyFormspree(404, null)).toMatchObject({ error_class: "not_found" });
    expect(classifyFormspree(422, {})).toMatchObject({ error_class: "rejected" });
    expect(classifyFormspree(429, {})).toMatchObject({ error_class: "rate_limited" });
    expect(classifyFormspree(503, {})).toMatchObject({ error_class: "server_error" });
  });
  it("only accepts a well-formed Formspree endpoint override", () => {
    const old = process.env.FORMSPREE_ENDPOINT;
    process.env.FORMSPREE_ENDPOINT = "https://evil.example/f/abc"; expect(formspreeEndpoint()).toBe(FORMSPREE_DEFAULT);
    process.env.FORMSPREE_ENDPOINT = "https://formspree.io/f/abc123"; expect(formspreeEndpoint()).toBe("https://formspree.io/f/abc123");
    if (old === undefined) delete process.env.FORMSPREE_ENDPOINT; else process.env.FORMSPREE_ENDPOINT = old;
  });
});
