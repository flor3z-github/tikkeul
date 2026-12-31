import { beforeEach, describe, expect, it, vi } from "vitest";

const { limit } = vi.hoisted(() => ({ limit: vi.fn() }));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: () => ({ select: () => ({ is: () => ({ limit }) }) }),
  }),
}));

import { POST } from "./route";

describe("POST /api/keep-alive", () => {
  beforeEach(() => {
    limit.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("returns 200 without row data when the query succeeds", async () => {
    limit.mockResolvedValue({ data: [{ id: "seed" }], error: null });
    const res = await POST();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("returns 500 when the query errors, so the run shows as failed", async () => {
    limit.mockResolvedValue({ data: null, error: { message: "paused" } });
    expect((await POST()).status).toBe(500);
  });

  it("returns 500 when no row comes back", async () => {
    limit.mockResolvedValue({ data: [], error: null });
    expect((await POST()).status).toBe(500);
  });
});
