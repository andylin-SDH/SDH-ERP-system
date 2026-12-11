/**
 * 班表彙整寄信
 * - mode=tomorrow：明日排班（每日）
 * - mode=next-week：下週全週彙整（每週五）
 * 驗證：Authorization: Bearer CRON_SECRET 或 ?secret=
 * 測試：?dry=1 只組信不寄；收件人見 SCHEDULE_DIGEST_TO（預設 andylin@sdh-corp.com）
 */

import { NextRequest, NextResponse } from "next/server";
import { runScheduleDigest, type ScheduleDigestMode } from "@/lib/schedule/digest";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function verifyCron(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  const auth = req.headers.get("authorization");
  if (auth === `Bearer ${secret}`) return true;
  const q = req.nextUrl.searchParams.get("secret");
  return q === secret;
}

export async function GET(request: NextRequest) {
  if (!verifyCron(request)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  const modeRaw = (request.nextUrl.searchParams.get("mode") ?? "tomorrow").trim();
  if (modeRaw !== "tomorrow" && modeRaw !== "next-week") {
    return NextResponse.json(
      { ok: false, error: "mode 請用 tomorrow 或 next-week" },
      { status: 400 }
    );
  }
  const mode = modeRaw as ScheduleDigestMode;
  const dryRun = request.nextUrl.searchParams.get("dry") === "1";
  try {
    const result = await runScheduleDigest(mode, { dryRun });
    return NextResponse.json(result, { status: result.ok || dryRun ? 200 : 500 });
  } catch (e) {
    console.error("GET /api/cron/schedule-digest", e);
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
