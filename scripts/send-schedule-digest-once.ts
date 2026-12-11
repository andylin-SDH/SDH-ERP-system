/** 本機一次性寄班表彙整。用法：npx tsx --env-file=.env.local scripts/send-schedule-digest-once.ts [tomorrow|next-week] */
import { runScheduleDigest, type ScheduleDigestMode } from "@/lib/schedule/digest";

async function main() {
  const mode: ScheduleDigestMode = process.argv[2] === "next-week" ? "next-week" : "tomorrow";
  const result = await runScheduleDigest(mode);
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
