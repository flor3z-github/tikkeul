import { createClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/supabase/database.types";

// Supabase pauses Free plan projects that see too little database activity
// over 7 days. Vercel Schedules calls this a few times a day (see vercel.json)
// so quiet weeks don't take the app down.
//
// The `schedule/v1beta` trigger in vercel.json makes this function private on
// Vercel: it has no public URL, so there is no secret to check here. It only
// reads one shared seed category with the publishable key, which RLS already
// lets anyone read, and never returns row data.
export async function POST() {
  const supabase = createClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );

  const { data, error } = await supabase
    .from("categories")
    .select("id")
    .is("user_id", null)
    .limit(1);

  // Fail loudly: a non-2xx marks the run as failed in the schedule's history.
  if (error || data.length === 0) {
    console.error("[keep-alive] query failed", error?.message ?? "no rows");
    return Response.json({ ok: false }, { status: 500 });
  }

  return Response.json({ ok: true });
}
