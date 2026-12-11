/**
 * 班表彙整信：每日「明天」、每週五「下週」。
 * 測試階段收件人預設 andylin@sdh-corp.com，可用 SCHEDULE_DIGEST_TO 覆寫（逗號分隔）。
 */

import { getAppBaseUrl } from "@/lib/deep-link";
import { getTaipeiDateString } from "@/lib/taiwan-date";
import { bookingOverlaps, claimRanges } from "@/lib/schedule/dispatch";
import { addDays, formatDateLabel, mondayOf } from "@/lib/schedule/logic";
import type { ScheduleBooking, ScheduleWeekPayload } from "@/lib/schedule/types";
import { buildScheduleWeek } from "@/lib/schedule/week";
import { sendScheduleDigestEmail } from "@/lib/email";

const TEST_DEFAULT_TO = "andylin@sdh-corp.com";
const SYSTEM_VIEWER = { role: "董事長", name: "林安迪", email: TEST_DEFAULT_TO };

export type ScheduleDigestMode = "tomorrow" | "next-week";

function escapeHtml(s: string): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function bookingTime(booking: ScheduleBooking): string {
  const format = new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return `${format.format(new Date(booking.start))}–${format.format(new Date(booking.end))}`;
}

/** 測試階段：有 SCHEDULE_DIGEST_TO 用它；否則只寄給 Andy */
export function scheduleDigestRecipients(): string[] {
  const raw = process.env.SCHEDULE_DIGEST_TO?.trim();
  const list = (raw || TEST_DEFAULT_TO)
    .split(/[,;\s]+/)
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
  return [...new Set(list)];
}

function dayMeta(week: ScheduleWeekPayload, date: string): string {
  const info = week.dayInfo[date];
  if (info?.holiday) return info.holiday;
  if (info?.weekend) return "週末";
  if (!info?.workday) return "非工作日";
  return "平日";
}

function renderDaySection(week: ScheduleWeekPayload, date: string): string {
  const places = week.config.places.filter((p) => p.kind !== "leave");
  const leavePlace = week.config.places.find((p) => p.kind === "leave");
  const leavePeople = leavePlace
    ? [...new Set(week.claims.filter((c) => c.date === date && c.place === leavePlace.id).map((c) => c.person))]
    : [];
  const dayIssues = week.conflicts.filter((issue) => issue.cells.some((cell) => cell.date === date));

  const placeBlocks = places
    .map((place) => {
      const periodBlocks = week.config.periods
        .map((period) => {
          const slots = week.config.slots.filter((slot) => slot.period === period.id && place.slots.includes(slot.id));
          if (!slots.length) return "";
          const ids = slots.map((s) => s.id);
          const claims = week.claims.filter((c) => c.date === date && c.place === place.id && ids.includes(c.slot));
          const ranges = claimRanges(claims, slots);
          const bookings = week.bookings.filter((b) =>
            b.placeId === place.id && bookingOverlaps(b.start, b.end, date, period.start, period.end)
          );
          if (!ranges.length && !bookings.length) return "";
          const bookingHtml = bookings
            .map(
              (b) =>
                `<div style="margin:4px 0;color:#334155;font-size:13px;">📅 ${escapeHtml(b.show || b.title)} <span style="color:#64748b;">${escapeHtml(bookingTime(b))}${b.kind === "follow" ? " · 需跟錄" : b.kind === "own" ? " · 自有" : ""}</span></div>`
            )
            .join("");
          const claimHtml = ranges
            .map(
              (r) =>
                `<div style="margin:4px 0;color:#1e293b;font-size:13px;"><strong>${escapeHtml(r.person)}</strong> <span style="color:#64748b;">${escapeHtml(r.start)}–${escapeHtml(r.end)}${r.auto ? " · 自動" : ""}</span></div>`
            )
            .join("");
          return `
            <td style="vertical-align:top;padding:8px;border:1px solid #e2e8f0;min-width:120px;">
              <div style="font-size:11px;color:#94a3b8;margin-bottom:4px;">${escapeHtml(period.label)} ${escapeHtml(period.start)}–${escapeHtml(period.end)}</div>
              ${bookingHtml || ""}${claimHtml || (!bookingHtml ? `<span style="color:#94a3b8;font-size:12px;">—</span>` : "")}
            </td>`;
        })
        .join("");
      if (!periodBlocks.replace(/\s/g, "")) {
        return `
          <tr>
            <th style="text-align:left;padding:8px;border:1px solid #e2e8f0;background:#f8fafc;font-size:13px;white-space:nowrap;">${escapeHtml(place.name)}</th>
            <td colspan="${week.config.periods.length}" style="padding:8px;border:1px solid #e2e8f0;color:#94a3b8;font-size:12px;">無預約／未排班</td>
          </tr>`;
      }
      return `
        <tr>
          <th style="text-align:left;padding:8px;border:1px solid #e2e8f0;background:#f8fafc;font-size:13px;white-space:nowrap;">${escapeHtml(place.name)}</th>
          ${periodBlocks}
        </tr>`;
    })
    .join("");

  const leaveHtml =
    leavePeople.length > 0
      ? `<p style="margin:12px 0 0;color:#b45309;font-size:13px;">請假：${leavePeople.map(escapeHtml).join("、")}</p>`
      : "";
  const issueHtml =
    dayIssues.length > 0
      ? `<ul style="margin:8px 0 0;padding-left:18px;color:#b91c1c;font-size:13px;">${dayIssues
          .map((i) => `<li>${escapeHtml(i.message)}</li>`)
          .join("")}</ul>`
      : "";

  return `
    <div style="margin:0 0 24px;">
      <h3 style="margin:0 0 8px;color:#0f172a;font-size:16px;">${escapeHtml(formatDateLabel(date))} · ${escapeHtml(dayMeta(week, date))}</h3>
      <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;table-layout:fixed;">
        <thead>
          <tr>
            <th style="text-align:left;padding:8px;border:1px solid #e2e8f0;background:#f1f5f9;font-size:12px;width:88px;">場地</th>
            ${week.config.periods
              .map(
                (p) =>
                  `<th style="text-align:left;padding:8px;border:1px solid #e2e8f0;background:#f1f5f9;font-size:12px;">${escapeHtml(p.label)}</th>`
              )
              .join("")}
          </tr>
        </thead>
        <tbody>${placeBlocks}</tbody>
      </table>
      ${leaveHtml}
      ${issueHtml}
    </div>`;
}

function wrapEmail(params: {
  title: string;
  subtitle: string;
  bodyHtml: string;
  linkUrl: string;
}): string {
  return `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background-color:#f1f5f9;line-height:1.5;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f1f5f9;padding:24px 0;">
    <tr><td align="center">
      <table width="100%" cellpadding="0" cellspacing="0" style="max-width:720px;background:#ffffff;border-radius:12px;box-shadow:0 4px 6px rgba(0,0,0,0.05);overflow:hidden;">
        <tr>
          <td style="background:linear-gradient(135deg,#1e3a5f 0%,#2563eb 100%);padding:24px 28px;text-align:center;">
            <h1 style="margin:0;color:#ffffff;font-size:20px;font-weight:700;">SDH 盛德好 ERP</h1>
            <p style="margin:8px 0 0;color:rgba(255,255,255,0.9);font-size:14px;">${escapeHtml(params.subtitle)}</p>
          </td>
        </tr>
        <tr>
          <td style="padding:28px;">
            <p style="margin:0 0 8px;color:#0f172a;font-size:17px;font-weight:600;">${escapeHtml(params.title)}</p>
            <p style="margin:0 0 20px;color:#64748b;font-size:13px;">以下為場地預約與值班彙整（測試階段僅寄給指定收件人）。</p>
            ${params.bodyHtml}
            <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:8px;"><tr><td align="center">
              <a href="${params.linkUrl}" style="display:inline-block;background:#2563eb;color:#ffffff;font-size:14px;font-weight:600;text-decoration:none;padding:12px 28px;border-radius:8px;">開啟班表</a>
            </td></tr></table>
          </td>
        </tr>
        <tr><td style="padding:14px 28px;background:#f8fafc;border-top:1px solid #e2e8f0;">
          <p style="margin:0;color:#94a3b8;font-size:12px;">此為系統自動寄送，請勿直接回覆此信件。</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

export async function buildScheduleDigest(mode: ScheduleDigestMode): Promise<{
  mode: ScheduleDigestMode;
  subject: string;
  html: string;
  targetDates: string[];
  weekStart: string;
  warnings: string[];
}> {
  const today = getTaipeiDateString();
  if (mode === "tomorrow") {
    const target = addDays(today, 1);
    const weekStart = mondayOf(target);
    const week = await buildScheduleWeek(weekStart, SYSTEM_VIEWER, true);
    const body = renderDaySection(week, target);
    const subject = `【SDH ERP】明日班表 ${formatDateLabel(target)}`;
    const html = wrapEmail({
      title: `明日排班：${formatDateLabel(target)}`,
      subtitle: "每日班表通知",
      bodyHtml: body,
      linkUrl: `${getAppBaseUrl()}/dashboard?section=schedule`,
    });
    return { mode, subject, html, targetDates: [target], weekStart, warnings: week.warnings };
  }

  const nextMonday = addDays(mondayOf(today), 7);
  const week = await buildScheduleWeek(nextMonday, SYSTEM_VIEWER, true);
  const body = week.dates.map((d) => renderDaySection(week, d)).join("");
  const rangeLabel = `${formatDateLabel(week.dates[0])} — ${formatDateLabel(week.dates[6])}`;
  const subject = `【SDH ERP】下週班表彙整 ${week.dates[0]}～${week.dates[6]}`;
  const html = wrapEmail({
    title: `下週班表：${rangeLabel}`,
    subtitle: "每週五班表彙整",
    bodyHtml: body,
    linkUrl: `${getAppBaseUrl()}/dashboard?section=schedule`,
  });
  return { mode, subject, html, targetDates: week.dates, weekStart: nextMonday, warnings: week.warnings };
}

export async function runScheduleDigest(mode: ScheduleDigestMode, opts?: { dryRun?: boolean }) {
  const digest = await buildScheduleDigest(mode);
  const recipients = scheduleDigestRecipients();
  if (opts?.dryRun) {
    return { ok: true as const, dryRun: true, ...digest, recipients, sent: [] as string[], errors: [] as string[] };
  }
  const sent: string[] = [];
  const errors: string[] = [];
  for (const to of recipients) {
    const r = await sendScheduleDigestEmail({ to, subject: digest.subject, html: digest.html });
    if (r.ok) sent.push(to);
    else errors.push(`${to}: ${r.error ?? "send failed"}`);
  }
  return {
    ok: errors.length === 0,
    dryRun: false,
    mode: digest.mode,
    subject: digest.subject,
    weekStart: digest.weekStart,
    targetDates: digest.targetDates,
    warnings: digest.warnings,
    recipients,
    sent,
    errors,
  };
}
