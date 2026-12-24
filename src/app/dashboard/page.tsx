"use client";

import { Fragment, startTransition, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Image from "next/image";
import Link from "next/link";
import type { User } from "@/lib/types";
import type { TaskRow } from "@/modules/tasks";
import type { PartnerRow } from "@/modules/partners";
import {
  findPartnerDuplicateInList,
  formatPartnerDuplicateError,
} from "@/lib/partners/duplicate";
import type { MasterRow } from "@/lib/db/master";
import { buildPaidDuplicatePeers, findSimilarProjectNames, paidDuplicateAlertLines } from "@/lib/master/similar-name";
import { SimilarProjectNotice } from "@/components/master/SimilarProjectNotice";
import { PaidDuplicateAlert } from "@/components/master/PaidDuplicateNotice";
import { MasterProjectProgress } from "@/components/master/MasterProjectProgress";
import { MasterCaseCard } from "@/components/master/MasterCaseCard";
import { PaymentCollectionLink } from "@/components/PaymentCollectionLink";
import { PaymentCollectionLinkIcon } from "@/components/PaymentCollectionLinkIcon";
import { MasterEditHistory, type MasterEditLogItem } from "@/components/MasterEditHistory";
import type { PaymentSubmissionWithProject } from "@/lib/db/payment-collection";
import { formatTaipeiDateTime, getTaipeiDateString } from "@/lib/taiwan-date";
import { downloadTableAsExcelCsv } from "@/lib/export/download-table-excel";
import type { InvoiceRow, InvoiceInsertInput, FinanceRow, PaymentRecordInput, PaymentRecordRow } from "@/modules/finance";
import { sortInvoicesByInvoiceNumber, sortInvoicesForLedger } from "@/modules/finance";
import { AMEGO_UPLOAD_STATUS_VOID_PENDING, invoiceIsVoided, isEInvoiceTrackNumber } from "@/lib/invoice/ledger";
import {
  invoiceEInvoiceLaunchLabel,
  invoiceEInvoiceLockedMessage,
  isInvoiceEInvoiceLive,
} from "@/lib/invoice/launch";
import { InvoiceReviewPanel } from "@/components/invoice/InvoiceReviewPanel";
import { VoidInvoiceModal } from "@/components/invoice/VoidInvoiceModal";
import type { FinanceUpdateFields } from "@/lib/db/finance";
import type { PayoutRow } from "@/lib/db/payout";
import {
  applyHighestRatePerRecipient,
  displayPayoutTypeWithRate,
  isExtraBonusPayoutType,
} from "@/lib/payout-dedupe";
import { ensureMasterSectionForRole, ensureProductionSection, ensureScheduleSection, getSectionsForRole, isFullAccessRole, ROLE_VISIBILITY, ROLES } from "@/config/role-visibility";
import { ScheduleBoard } from "@/components/schedule/ScheduleBoard";
import { ProductionCaseApp } from "@/components/production-case/ProductionCaseApp";
import { PROJECT_TYPES, calc專案營收, kolExtraCostHint, projectRevenueFormulaHint } from "@/config/project-types";
import { DEFAULT_PROJECT_STATUS_OPTIONS } from "@/config/project-status-defaults";
import { DEFAULT_PROJECT_EXPENSE_TYPE_OPTIONS } from "@/config/project-expense-type-defaults";
import { DEFAULT_TASK_TYPE_OPTIONS } from "@/config/task-type-defaults";
import { MASTER_PAYOUT_DEFAULTS, isCompanySupervisor, isPayoutModeB, isTwoRolePayoutProject, projectSupervisorForOpener } from "@/config/master-payout-defaults";
import type { PayoutDedupeRulesByMode } from "@/config/payout-dedupe-defaults";
import { TABLE_KEYS, TABLE_LABELS, TABLE_COLUMNS, ROLE_SECTION_KEYS_FOR_UI } from "@/config/table-columns";
import {
  OVERVIEW_KPI_KEYS,
  OVERVIEW_KPI_LABELS,
  getDefaultOverviewKpisForRole,
  type OverviewKpiKey,
} from "@/config/overview-kpi";
import { SocialLinkIcons } from "@/components/SocialLinkIcons";
import { ErpLoginPanel, fetchSessionWithRetry } from "@/components/ErpLoginPanel";
import { SessionExpiryMonitor } from "@/components/SessionExpiryMonitor";
import { buildEmployeeUserNames } from "@/lib/users/employee-users";
import {
  PartnersMasterDetail,
  partnerGradeKey,
  type PartnerEditLogItem,
  type PartnersGradeFilter,
  type PartnersListPageSize,
} from "@/components/partners/PartnersMasterDetail";
import { AuditLogPanel } from "@/components/audit/AuditLogPanel";
import { isPartnerAgentBlockedKey } from "@/lib/db/partner-approval";
import { normalizePartnerBoolean } from "@/lib/partners/boolean";
import { normalizeDecimalString } from "@/lib/number-normalize";
import { TASK_DUE_SOON_DAYS } from "@/config/task-due";
import {
  aggregateTasksByAssignee,
  dueDaysFromToday,
  filterTasksForWorkloadDrill,
  getTaskDueUiStatus,
  workloadDrillKindLabel,
  type WorkloadDrillKind,
} from "@/lib/task-due";

/** 安全解析 Response：空 body 或非 JSON 時回傳 {}，避免 "Unexpected end of JSON input" */
async function safeResJson(r: Response): Promise<Record<string, unknown>> {
  const text = await r.text();
  if (!text.trim()) return {};
  try {
    return (JSON.parse(text) as Record<string, unknown>) ?? {};
  } catch {
    return {};
  }
}

/** KOL 帳號 scope 存 PartnerID；選單選項為「ID — 合作夥伴名稱」 */
function kolPartnerSelectOptions(partners: PartnerRow[]): string[] {
  const rows = partners
    .filter((p) => String(p.PartnerID ?? "").trim())
    .map((p) => `${String(p.PartnerID).trim()} — ${String(p.合作夥伴名稱 ?? "").trim()}`)
    .sort((a, b) => a.localeCompare(b, "zh-TW"));
  return [...new Set(rows)];
}

function parseKolPartnerOptionToScope(opt: string): string {
  const s = opt.trim();
  if (!s) return "";
  const sep = " — ";
  const i = s.indexOf(sep);
  return i === -1 ? s : s.slice(0, i).trim();
}

function kolScopeButtonLabel(scopeStored: string, options: string[]): string {
  const id = String(scopeStored ?? "").trim();
  if (!id) return "";
  const hit = options.find((o) => o.startsWith(`${id} — `) || parseKolPartnerOptionToScope(o) === id);
  return hit ?? id;
}

/** 專案營收 = 專案總金額未稅 − 專案額外成本 − KOL費用未稅（見 calc專案營收） */

/** 分潤表欄位顯示順序（所有人一致）：分潤金額 → 分潤成數、專案名稱 → 其餘 */
const PAYOUT_DISPLAY_ORDER = [
  "分潤金額",
  "分潤成數",
  "專案名稱",
  "分潤匯款日期",
  "專案ID",
  "廠商預計付款日",
  "廠商付款日期",
  "專案營收",
  "專案總金額未稅",
  "分潤類型",
  "領取人",
] as const;

/** ③ 可見欄位儲存舊 key 時對應到新欄位 */
const PAYOUT_COLUMN_LEGACY_MAP: Record<string, string> = {
  專案預計匯款日: "廠商預計付款日",
  專案實際入帳日期: "廠商付款日期",
};

function normalizePayoutVisibleKeys(keys: string[]): string[] {
  return [...new Set(keys.map((k) => PAYOUT_COLUMN_LEGACY_MAP[k] ?? k))];
}

function sortPayoutColumnsForDisplay(cols: string[]): string[] {
  return [...cols].sort((a, b) => {
    const ia = PAYOUT_DISPLAY_ORDER.indexOf(a as (typeof PAYOUT_DISPLAY_ORDER)[number]);
    const ib = PAYOUT_DISPLAY_ORDER.indexOf(b as (typeof PAYOUT_DISPLAY_ORDER)[number]);
    return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
  });
}

const RENDER_CHUNK_SIZE = 120;
/** 發票清冊：可選每頁筆數 */
const INVOICE_LIST_PAGE_SIZE_OPTIONS = [50, 100, 200] as const;
type InvoiceListPageSize = (typeof INVOICE_LIST_PAGE_SIZE_OPTIONS)[number];
type MasterCreatedSortDirection = "desc" | "asc";

/** 金額顯示用（數字型態，千分位） */
function formatAmount(v: string | null | undefined): string {
  if (v == null || String(v).trim() === "") return "—";
  const n = Number(String(v).replace(/,/g, ""));
  if (Number.isNaN(n)) return String(v);
  return n.toLocaleString("zh-TW");
}

/** 任務時間戳顯示（Asia/Taipei，後端存 ISO） */
function formatTaskDisplayTime(iso: string | null | undefined): string {
  if (iso == null || String(iso).trim() === "") return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString("zh-TW", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

type TasksSortMode = "dueAsc" | "dueDesc" | "createdDesc" | "assigneeAsc" | "projectAsc";

const TASKS_SORT_OPTIONS: Array<{ value: TasksSortMode; label: string }> = [
  { value: "dueAsc", label: "到期日：近→遠" },
  { value: "dueDesc", label: "到期日：遠→近" },
  { value: "createdDesc", label: "最近建立" },
  { value: "assigneeAsc", label: "負責人 A→Z" },
  { value: "projectAsc", label: "專案名稱" },
];

function taskDueSortKey(t: TaskRow, emptyAsLate: boolean): number {
  const s = String(t.到期日 ?? "").trim().slice(0, 10);
  if (!s) return emptyAsLate ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? (emptyAsLate ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY) : ms;
}

function sortTaskRows(rows: TaskRow[], mode: TasksSortMode): TaskRow[] {
  const list = [...rows];
  list.sort((a, b) => {
    if (mode === "dueAsc" || mode === "dueDesc") {
      const da = taskDueSortKey(a, mode === "dueAsc");
      const db = taskDueSortKey(b, mode === "dueAsc");
      if (da !== db) return mode === "dueAsc" ? da - db : db - da;
    } else if (mode === "createdDesc") {
      const ta = Date.parse(String(a.開始時間 ?? "")) || 0;
      const tb = Date.parse(String(b.開始時間 ?? "")) || 0;
      if (ta !== tb) return tb - ta;
    } else if (mode === "assigneeAsc") {
      const cmp = String(a.任務負責人 ?? "").localeCompare(String(b.任務負責人 ?? ""), "zh-Hant");
      if (cmp !== 0) return cmp;
    } else if (mode === "projectAsc") {
      const cmp = String(a.專案名稱 ?? a.專案ID ?? "").localeCompare(
        String(b.專案名稱 ?? b.專案ID ?? ""),
        "zh-Hant"
      );
      if (cmp !== 0) return cmp;
    }
    return String(a.任務ID ?? "").localeCompare(String(b.任務ID ?? ""), "zh-TW");
  });
  return list;
}

function sortMasterRowsByCreatedAt(rows: MasterRow[], direction: MasterCreatedSortDirection): MasterRow[] {
  return [...rows].sort((a, b) => {
    const ta = Date.parse(a.created_at ?? "") || 0;
    const tb = Date.parse(b.created_at ?? "") || 0;
    if (ta !== tb) return direction === "desc" ? tb - ta : ta - tb;
    return direction === "desc"
      ? String(b.專案ID ?? "").localeCompare(String(a.專案ID ?? ""), "zh-TW")
      : String(a.專案ID ?? "").localeCompare(String(b.專案ID ?? ""), "zh-TW");
  });
}

function formatTaskDueYmd(ymd: string | null | undefined): string {
  const s = String(ymd ?? "").trim();
  if (!s) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) return s;
  return `${m[1]}/${m[2]}/${m[3]}`;
}

function formatTaskDueShortHint(t: TaskRow): string {
  if (t.任務完成 || !t.到期日?.trim()) return "";
  const d = dueDaysFromToday(t.到期日);
  if (d === null) return "";
  if (d < 0) return `逾期 ${-d} 天`;
  if (d <= TASK_DUE_SOON_DAYS) return `剩 ${d} 天`;
  return "";
}

/** 新增／批次發票表單欄位順序（不含廠商預計付款日；清冊列表仍可顯示／編輯既有資料） */
const INVOICE_DRAFT_KEYS = [
  "專案ID",
  "發票號碼",
  "發票日期",
  "收款對象",
  "發票金額含稅",
  "廠商付款日期",
  "備註",
] as const;

/** 發票清冊／批次表單以 HTML date 編輯的欄位 */
const INVOICE_DATE_INPUT_KEYS = new Set<string>(["發票日期", "廠商預計付款日", "廠商付款日期"]);

function invoiceListThClass(colKey: string): string {
  if (INVOICE_DATE_INPUT_KEYS.has(colKey)) {
    return "w-[7.25rem] min-w-[6.75rem] max-w-[7.75rem] px-1.5 py-3.5 text-left text-xs font-bold uppercase tracking-wider text-stone-600";
  }
  if (colKey === "收款對象") {
    return "min-w-[13rem] max-w-[22rem] px-3 py-3.5 text-left text-xs font-bold uppercase tracking-wider text-stone-600";
  }
  if (colKey === "專案ID") {
    return "px-4 py-3.5 text-left text-xs font-bold uppercase tracking-wider text-amber-800";
  }
  return "px-4 py-3.5 text-left text-xs font-bold uppercase tracking-wider text-stone-600";
}

const INVOICE_DATE_CELL_CLS = "w-[7.25rem] min-w-[6.75rem] max-w-[7.75rem] px-1.5 py-2 align-middle";
const INVOICE_DATE_INPUT_CLS =
  "w-full min-w-0 max-w-[7.25rem] rounded border border-stone-200 bg-white px-1 py-1 text-xs font-sans tabular-nums text-stone-800 focus:border-amber-500/60 focus:outline-none disabled:opacity-60 [color-scheme:light]";

/** 發票金額含稅：較醒目的數字輸入（右對齊、等寬數字、琥珀邊框與淺底） */
const INVOICE_AMOUNT_INPUT_CLS =
  "w-full min-w-[7.5rem] max-w-[13rem] rounded-lg border-2 border-amber-400/75 bg-amber-50/90 px-2.5 py-1.5 text-right text-sm font-semibold tabular-nums tracking-tight text-stone-900 shadow-sm shadow-amber-200/20 placeholder:text-stone-400 focus:border-amber-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-400/35 disabled:opacity-60 [color-scheme:light]";

function emptyInvoiceDraftRow(): Record<string, string> {
  const row = Object.fromEntries(INVOICE_DRAFT_KEYS.map((k) => [k, ""])) as Record<string, string>;
  row.發票日期 = getTaipeiDateString();
  return row;
}

type InvoiceDraftKey = (typeof INVOICE_DRAFT_KEYS)[number];

const INVOICE_IMPORT_HEADER_ALIASES: Record<string, InvoiceDraftKey> = {
  專案id: "專案ID",
  專案ID: "專案ID",
  對應專案: "專案ID",
  projectid: "專案ID",
  project_id: "專案ID",
  發票號碼: "發票號碼",
  發票編號: "發票號碼",
  憑證號碼: "發票號碼",
  發票日期: "發票日期",
  發票開立日: "發票日期",
  發票開立日期: "發票日期",
  開立日期: "發票日期",
  收款對象: "收款對象",
  付款方: "收款對象",
  客戶名稱: "收款對象",
  客戶: "收款對象",
  發票金額含稅: "發票金額含稅",
  含稅金額: "發票金額含稅",
  收款金額: "發票金額含稅",
  金額: "發票金額含稅",
  廠商付款日期: "廠商付款日期",
  收款日期: "廠商付款日期",
  實際收款日: "廠商付款日期",
  付款日期: "廠商付款日期",
  備註: "備註",
  note: "備註",
  notes: "備註",
};

function normalizeInvoiceImportHeader(header: string): string {
  return String(header ?? "").replace(/[\s　｜|/\\()（）:_-]/g, "").trim().toLowerCase();
}

function parseDelimitedLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        quoted = !quoted;
      }
    } else if (ch === delimiter && !quoted) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map((v) => v.trim());
}

function parseInvoiceImportText(text: string): {
  headers: string[];
  mappedKeys: Array<InvoiceDraftKey | "">;
  rows: Record<string, string>[];
  error: string | null;
} {
  const rawLines = String(text ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .filter((line) => line.trim() !== "");
  if (rawLines.length === 0) return { headers: [], mappedKeys: [], rows: [], error: null };
  if (rawLines.length < 2) return { headers: [], mappedKeys: [], rows: [], error: "請貼上含標題列與至少一筆資料的表格" };

  const delimiter = rawLines.some((line) => line.includes("\t")) ? "\t" : ",";
  const headers = parseDelimitedLine(rawLines[0], delimiter);
  const mappedKeys = headers.map((h) => INVOICE_IMPORT_HEADER_ALIASES[normalizeInvoiceImportHeader(h)] ?? "");
  const rows = rawLines.slice(1).map((line) => {
    const cells = parseDelimitedLine(line, delimiter);
    const row = emptyInvoiceDraftRow();
    mappedKeys.forEach((key, idx) => {
      if (!key) return;
      row[key] = cells[idx] ?? "";
    });
    if (!String(row.發票日期 ?? "").trim()) {
      row.發票日期 = getTaipeiDateString();
    }
    return row;
  }).filter((row) => INVOICE_DRAFT_KEYS.some((key) => String(row[key] ?? "").trim() !== ""));

  return {
    headers,
    mappedKeys,
    rows,
    error: rows.length === 0 ? "沒有解析到可匯入的資料列" : null,
  };
}

type InvoiceLedgerTab = "all" | "credited" | "uncredited";

/** 廠商付款日期已填＝已入帳（畫面即時值，含未存檔編輯） */
function invoiceIsCredited(row: InvoiceRow): boolean {
  return Boolean(normalizeDateForInput(String(row.廠商付款日期 ?? "")));
}

/** 入帳分類用：僅依上次成功存檔的廠商付款日期 */
type InvoiceLedgerSnapshot = Readonly<Record<string, string>>;

function buildInvoiceLedgerSnapshot(rows: InvoiceRow[]): Record<string, string> {
  const snap: Record<string, string> = {};
  for (const r of rows) {
    const id = typeof r.id === "string" ? r.id.trim() : "";
    if (id) snap[id] = String(r.廠商付款日期 ?? "");
  }
  return snap;
}

function invoiceSavedVendorPaymentDate(row: InvoiceRow, snap: InvoiceLedgerSnapshot): string {
  const id = typeof row.id === "string" ? row.id.trim() : "";
  if (id && id in snap) return snap[id];
  return String(row.廠商付款日期 ?? "");
}

function invoiceIsCreditedForLedger(row: InvoiceRow, snap: InvoiceLedgerSnapshot): boolean {
  return Boolean(normalizeDateForInput(invoiceSavedVendorPaymentDate(row, snap)));
}

function filterInvoicesByLedgerTab(
  rows: InvoiceRow[],
  tab: InvoiceLedgerTab,
  snap: InvoiceLedgerSnapshot
): InvoiceRow[] {
  if (tab === "credited") return rows.filter((r) => invoiceIsCreditedForLedger(r, snap));
  if (tab === "uncredited") return rows.filter((r) => !invoiceIsCreditedForLedger(r, snap));
  return rows;
}

function invoiceMonthKeyForLedgerTab(
  row: InvoiceRow,
  tab: InvoiceLedgerTab,
  snap: InvoiceLedgerSnapshot
): string {
  return tab === "credited" ? invoiceCreditedMonthKeyForLedger(row, snap) : invoiceMonthKey(row);
}

function invoiceMonthKey(row: InvoiceRow): string {
  const invoiceDate = String(row.發票日期 ?? "").trim();
  const paymentDate = String(row.廠商付款日期 ?? "").trim();
  const raw = invoiceDate || paymentDate;
  const iso = normalizeDateForInput(raw);
  if (iso) return iso.slice(0, 7);
  return "未分類";
}

/** 已入帳列表依「廠商付款日期」分月（畫面即時值） */
function invoiceCreditedMonthKey(row: InvoiceRow): string {
  const iso = normalizeDateForInput(String(row.廠商付款日期 ?? ""));
  if (iso) return iso.slice(0, 7);
  return "未分類";
}

/** 已入帳列表依「已存檔」廠商付款日期分月 */
function invoiceCreditedMonthKeyForLedger(row: InvoiceRow, snap: InvoiceLedgerSnapshot): string {
  const iso = normalizeDateForInput(invoiceSavedVendorPaymentDate(row, snap));
  if (iso) return iso.slice(0, 7);
  return "未分類";
}

function invoiceMonthLabel(key: string): string {
  if (key === "all") return "全部";
  if (key === "未分類") return "未分類";
  const [year, month] = key.split("-");
  if (!year || !month) return key;
  return `${year}/${month}`;
}

const PAYMENT_RECORD_KEYS = ["發票號碼", "付款日期", "付款專案", "付款對象", "付款金額", "備註"] as const;

function emptyPaymentRecordDraftRow(): Record<string, string> {
  return Object.fromEntries(PAYMENT_RECORD_KEYS.map((k) => [k, ""])) as Record<string, string>;
}

type InvoiceProjectOption = {
  id: string;
  name: string;
  searchText: string;
};

function invoiceProjectDisplayName(option: InvoiceProjectOption | undefined, fallbackId: string): string {
  if (!option) return fallbackId;
  return option.name || option.id;
}

function InvoiceProjectSearchSelect({
  value,
  options,
  disabled,
  onChange,
  onBlur,
  placeholder = "搜尋專案名稱",
  clearLabel = "不綁定專案",
  inputClassName,
}: {
  value: string;
  options: InvoiceProjectOption[];
  disabled?: boolean;
  onChange: (projectId: string) => void;
  onBlur?: () => void;
  placeholder?: string;
  clearLabel?: string;
  inputClassName?: string;
}) {
  const normalizedValue = String(value ?? "").trim();
  const selected = options.find((opt) => opt.id === normalizedValue);
  const [query, setQuery] = useState(() => invoiceProjectDisplayName(selected, normalizedValue));
  const [open, setOpen] = useState(false);

  useEffect(() => {
    setQuery(invoiceProjectDisplayName(selected, normalizedValue));
  }, [normalizedValue, selected]);

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = q
      ? options.filter((opt) => opt.searchText.toLowerCase().includes(q))
      : options;
    return rows.slice(0, 30);
  }, [options, query]);

  return (
    <div className="relative">
      <input
        type="text"
        value={query}
        disabled={disabled}
        placeholder={placeholder}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          const next = e.target.value;
          setQuery(next);
          setOpen(true);
          if (next.trim() === "") onChange("");
        }}
        onBlur={() => {
          window.setTimeout(() => {
            setOpen(false);
            const current = options.find((opt) => opt.id === String(value ?? "").trim());
            setQuery(invoiceProjectDisplayName(current, String(value ?? "").trim()));
            onBlur?.();
          }, 120);
        }}
        className={
          inputClassName ??
          "w-full min-w-[10rem] rounded border border-stone-200 bg-white px-2 py-1.5 text-xs font-medium text-stone-900 placeholder:text-stone-400 focus:border-amber-500/60 focus:outline-none disabled:opacity-60"
        }
      />
      {open && !disabled && (
        <div className="absolute left-0 top-full z-50 mt-1 max-h-56 w-full min-w-[18rem] overflow-auto rounded-lg border border-stone-200 bg-white py-1 text-xs shadow-xl">
          <button
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              onChange("");
              setQuery("");
              setOpen(false);
            }}
            className="block w-full px-3 py-2 text-left text-stone-500 hover:bg-amber-50 hover:text-stone-900"
          >
            {clearLabel}
          </button>
          {filteredOptions.length === 0 ? (
            <div className="px-3 py-2 text-stone-400">沒有符合的專案</div>
          ) : (
            filteredOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  onChange(opt.id);
                  setQuery(invoiceProjectDisplayName(opt, opt.id));
                  setOpen(false);
                }}
                className="block w-full px-3 py-2 text-left hover:bg-amber-50"
              >
                <span className="block truncate font-medium text-stone-900">{opt.name || opt.id}</span>
                <span className="block truncate text-[10px] text-stone-500">{opt.id}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

/** 草稿列內多專案：用逗號串接專案ID（SDH 專案ID 不含逗號） */
function parseInvoiceDraftProjectIds(raw: string | null | undefined): string[] {
  return String(raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function joinInvoiceDraftProjectIds(ids: string[]): string {
  return [...new Set(ids.map((id) => id.trim()).filter(Boolean))].join(",");
}

/** 新增發票：一列可選多個專案，存檔時展開成多筆（同發票號碼、各綁一專案） */
function InvoiceProjectMultiSelect({
  value,
  options,
  disabled,
  onChange,
  masterById,
  canShowAmounts,
}: {
  value: string;
  options: InvoiceProjectOption[];
  disabled?: boolean;
  onChange: (joinedProjectIds: string) => void;
  masterById?: Map<string, MasterRow>;
  canShowAmounts?: (row: MasterRow | undefined) => boolean;
}) {
  const selectedIds = useMemo(() => parseInvoiceDraftProjectIds(value), [value]);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = q
      ? options.filter((opt) => opt.searchText.toLowerCase().includes(q))
      : options;
    return rows.filter((opt) => !selectedSet.has(opt.id)).slice(0, 30);
  }, [options, query, selectedSet]);

  const selectedOptions = useMemo(
    () =>
      selectedIds.map((id) => {
        const opt = options.find((o) => o.id === id);
        return { id, name: invoiceProjectDisplayName(opt, id) };
      }),
    [options, selectedIds]
  );

  return (
    <div className="relative w-full min-w-0">
      {selectedOptions.length > 0 ? (
        <div className="mb-1 flex flex-wrap gap-1">
          {selectedOptions.map((opt) => (
            <span
              key={opt.id}
              className="inline-flex max-w-full items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-950 ring-1 ring-amber-200/80"
              title={opt.id}
            >
              <span className="truncate">{opt.name}</span>
              {masterById ? (
                <TaskProjectInfoButton
                  project={masterById.get(opt.id)}
                  showAmounts={canShowAmounts?.(masterById.get(opt.id)) ?? false}
                />
              ) : null}
              <button
                type="button"
                disabled={disabled}
                aria-label={`移除 ${opt.name}`}
                onClick={() => onChange(joinInvoiceDraftProjectIds(selectedIds.filter((id) => id !== opt.id)))}
                className="shrink-0 text-amber-800/70 hover:text-red-700 disabled:opacity-50"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      ) : null}
      <input
        type="text"
        value={query}
        disabled={disabled}
        placeholder={selectedIds.length > 0 ? "再搜尋加入其他專案…" : "搜尋專案名稱（可多選）"}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onBlur={() => {
          window.setTimeout(() => setOpen(false), 120);
        }}
        className="w-full rounded-lg border border-stone-200 bg-white px-2.5 py-2 text-sm font-medium text-stone-900 placeholder:text-stone-400 focus:border-amber-500/60 focus:outline-none disabled:opacity-60"
      />
      {open && !disabled ? (
        <div className="absolute left-0 right-0 top-full z-50 mt-1 max-h-64 overflow-auto rounded-lg border border-stone-200 bg-white py-1 text-sm shadow-xl">
          <button
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              onChange("");
              setQuery("");
              setOpen(false);
            }}
            className="block w-full px-3 py-2.5 text-left text-stone-500 hover:bg-amber-50 hover:text-stone-900"
          >
            清空／不綁定專案
          </button>
          {filteredOptions.length === 0 ? (
            <div className="px-3 py-2.5 text-stone-400">
              {selectedIds.length > 0 && !query.trim() ? "已選專案皆在上方；可搜尋再加入" : "沒有符合的專案"}
            </div>
          ) : (
            filteredOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  onChange(joinInvoiceDraftProjectIds([...selectedIds, opt.id]));
                  setQuery("");
                }}
                className="block w-full px-3 py-2.5 text-left hover:bg-amber-50"
              >
                <span className="block truncate font-medium text-stone-900">{opt.name || opt.id}</span>
                <span className="block truncate text-[11px] text-stone-500">{opt.id}</span>
              </button>
            ))
          )}
        </div>
      ) : null}
      {selectedIds.length > 1 ? (
        <p className="mt-1 text-[10px] text-amber-800/80">
          將建立 {selectedIds.length} 筆（同號各綁一專案；金額依各專案總金額未稅×1.05）
        </p>
      ) : null}
    </div>
  );
}

/** 專案總金額未稅 → 發票金額含稅（五稅，四捨五入至整數元） */
function projectUntaxedToInvoiceTaxIncluded(untaxed: number): string {
  if (!Number.isFinite(untaxed) || untaxed <= 0) return "";
  return String(Math.round(untaxed * 1.05));
}

/** KOL 發票請款的含稅金額：未稅 × 1.05，四捨五入至整數元 */
function kolUntaxedToTaxIncludedAmount(raw: string | null | undefined): number {
  const n = parseNumericField(raw);
  if (!(n > 0)) return 0;
  return Math.round(n * 1.05);
}

/**
 * 含稅合計：同一張 KOL 發票的未稅先加總再乘 1.05，避免逐列四捨五入差幾元。
 * 勞報沒有營業稅，維持實領／給付／未稅。
 */
function kolRemitTaxIncludedTotal(
  rows: Array<{
    專案ID?: string;
    請款方式?: string;
    請款憑證摘要?: string;
    KOL發票號碼?: string;
    KOL費用未稅?: string;
    實領金額?: string;
    給付總額?: string;
  }>
): number {
  const invoiceGroups = new Map<string, number>();
  let labor = 0;
  for (const row of rows) {
    if (row.請款方式 === "勞務報酬") {
      labor += parseNumericField(row.實領金額 || row.給付總額 || row.KOL費用未稅);
      continue;
    }
    const invoiceNo = String(row.KOL發票號碼 ?? "").trim();
    const key = invoiceNo || `__pid__${String(row.專案ID ?? "").trim()}`;
    invoiceGroups.set(key, (invoiceGroups.get(key) ?? 0) + parseNumericField(row.KOL費用未稅));
  }
  let total = labor;
  for (const untaxed of invoiceGroups.values()) {
    if (untaxed > 0) total += Math.round(untaxed * 1.05);
  }
  return total;
}

/** 新增草稿：一列多專案 → 展開成多筆；可依各專案「專案總金額未稅×1.05」帶入金額 */
function expandInvoiceDraftRowsForSave(
  rows: Array<Record<string, string>>,
  opts?: { useProjectAmounts?: boolean; amountByProjectId?: Map<string, number> }
): Array<Record<string, string>> {
  const useProjectAmounts = opts?.useProjectAmounts !== false;
  const amountByProjectId = opts?.amountByProjectId ?? new Map<string, number>();
  const out: Array<Record<string, string>> = [];
  for (const row of rows) {
    if (!String(row.發票號碼 ?? "").trim()) continue;
    const pids = parseInvoiceDraftProjectIds(row.專案ID);
    const draftAmount = String(row.發票金額含稅 ?? "").trim();
    if (pids.length === 0) {
      out.push({ ...row, 專案ID: "" });
      continue;
    }
    pids.forEach((pid) => {
      let amount = draftAmount;
      let note = String(row.備註 ?? "").trim();
      if (useProjectAmounts) {
        const untaxed = amountByProjectId.get(pid) ?? 0;
        const fromProject = projectUntaxedToInvoiceTaxIncluded(untaxed);
        if (fromProject) {
          amount = fromProject;
          const tag = `依專案總金額未稅 ${untaxed} ×1.05`;
          note = note.includes("依專案總金額未稅") ? note : note ? `${note}；${tag}` : tag;
        }
      }
      out.push({
        ...row,
        專案ID: pid,
        發票金額含稅: amount,
        備註: note,
      });
    });
  }
  return out;
}

/** 付款對象：依歷史紀錄打字快速選擇（仍可輸入新名稱） */
function PaymentRecipientAutocomplete({
  value,
  options,
  disabled,
  onChange,
  placeholder = "付款對象",
}: {
  value: string;
  options: string[];
  disabled?: boolean;
  onChange: (v: string) => void;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const normalized = String(value ?? "").trim();

  const filtered = useMemo(() => {
    const q = normalized.toLowerCase();
    const base = [...new Set(options.map((o) => String(o ?? "").trim()).filter(Boolean))].sort((a, b) =>
      a.localeCompare(b, "zh-TW")
    );
    if (!q) return base.slice(0, 40);
    return base.filter((o) => o.toLowerCase().includes(q)).slice(0, 40);
  }, [options, normalized]);

  const showList = open && !disabled && filtered.length > 0;

  return (
    <div className="relative">
      <input
        type="text"
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        autoComplete="off"
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
        onBlur={() => {
          window.setTimeout(() => setOpen(false), 120);
        }}
        className="w-full min-w-[10rem] rounded border border-stone-200 bg-white px-2 py-1.5 text-xs text-stone-800 placeholder:text-stone-400 focus:border-emerald-500/60 focus:outline-none disabled:opacity-60"
      />
      {showList && (
        <div className="absolute left-0 top-full z-50 mt-1 max-h-56 w-full min-w-[14rem] overflow-auto rounded-lg border border-stone-200 bg-white py-1 text-xs shadow-xl">
          {filtered.map((name) => (
            <button
              key={name}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                onChange(name);
                setOpen(false);
              }}
              className="block w-full px-3 py-2 text-left font-medium text-stone-800 hover:bg-emerald-50"
            >
              {name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ClickableProjectName({
  name,
  projectId,
  onOpen,
}: {
  name: string;
  projectId: string;
  onOpen: (projectId: string) => void;
}) {
  const label = name.trim() || "—";
  const pid = projectId.trim();
  if (!pid || label === "—") {
    return <span className="break-words whitespace-normal">{label}</span>;
  }
  return (
    <button
      type="button"
      onClick={() => onOpen(pid)}
      className="max-w-full break-words whitespace-normal text-left font-medium leading-snug text-amber-900 underline decoration-amber-300/80 underline-offset-2 transition hover:text-amber-700 hover:decoration-amber-500"
      title={`查看專案內容：${label}`}
    >
      {label}
    </button>
  );
}

function TaskProjectInfoButton({
  project,
  showAmounts = false,
}: {
  project: MasterRow | undefined;
  /** 金額僅專案相關人員／全權角色可見 */
  showAmounts?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; placeAbove: boolean }>({
    top: 0,
    left: 0,
    placeAbove: false,
  });
  const anchorRef = useRef<HTMLSpanElement>(null);

  const updatePos = useCallback(() => {
    const el = anchorRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const width = 288;
    const margin = 8;
    let left = r.left;
    if (left + width > window.innerWidth - margin) {
      left = Math.max(margin, window.innerWidth - width - margin);
    }
    if (left < margin) left = margin;
    const placeAbove = r.bottom + 280 > window.innerHeight - margin;
    setPos({
      top: placeAbove ? r.top - 6 : r.bottom + 6,
      left,
      placeAbove,
    });
  }, []);

  if (!project) return null;
  const fields = [
    ["KOL名稱", String(project.KOL名稱 ?? "").trim() || "—"],
    ...(showAmounts
      ? ([
          ["專案總金額未稅", formatAmount(project.專案總金額未稅)],
          ["專案額外成本", formatAmount(project.專案成本)],
          ["KOL費用未稅", formatAmount(project.KOL費用未稅)],
          ["KOL應收額外成本（車馬費等）", formatAmount(project.KOL應收額外成本)],
          [
            "專案營收",
            formatAmount(calc專案營收(project.專案總金額未稅, project.專案成本, project.KOL費用未稅)),
          ],
        ] as const)
      : ([] as const)),
    ["專案狀態", project.專案狀態 || "—"],
    ["廠商名稱（發票抬頭）", project.廠商名稱 || "—"],
    ["統一編號", project.統一編號 || "—"],
    ["收件人 Email", project.收件人Email || "—"],
    ["發票品名", project.發票品名 || "—"],
    ["預計付款日", formatPartnerDateDisplay(project.廠商預計付款日)],
  ] as const;

  return (
    <span
      ref={anchorRef}
      className="relative inline-flex"
      onClick={(e) => e.stopPropagation()}
      onMouseEnter={() => {
        updatePos();
        setOpen(true);
      }}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => {
        updatePos();
        setOpen(true);
      }}
      onBlur={() => setOpen(false)}
    >
      <button
        type="button"
        className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-amber-300 bg-amber-50 text-[11px] font-bold text-amber-800 shadow-sm transition hover:bg-amber-100 focus:outline-none focus:ring-2 focus:ring-amber-300/70"
        aria-label="查看專案資訊"
      >
        i
      </button>
      {open ? (
        <span
          className="pointer-events-none fixed z-[80] w-72 rounded-xl border border-amber-200 bg-white p-3 text-left text-xs shadow-2xl ring-1 ring-stone-200/70"
          style={{
            top: pos.top,
            left: pos.left,
            transform: pos.placeAbove ? "translateY(-100%)" : undefined,
          }}
          role="tooltip"
        >
          <span className="mb-2 block border-b border-stone-100 pb-2">
            <span className="block break-words whitespace-normal text-sm font-bold leading-snug text-stone-900">
              {project.專案名稱 || project.專案ID}
            </span>
            <span className="mt-0.5 block truncate text-[11px] text-stone-500">{project.專案ID}</span>
          </span>
          <span className="grid grid-cols-2 gap-x-3 gap-y-2">
            {fields.map(([label, value]) => (
              <span key={label} className={label === "KOL名稱" ? "col-span-2 min-w-0" : "min-w-0"}>
                <span className="block text-[10px] font-semibold text-stone-400">{label}</span>
                <span
                  className={
                    label === "KOL名稱"
                      ? "mt-0.5 block break-words whitespace-normal font-semibold text-stone-900"
                      : "mt-0.5 block truncate font-medium text-stone-700"
                  }
                >
                  {value}
                </span>
              </span>
            ))}
          </span>
          {project.專案內容 ? (
            <span className="mt-2 block border-t border-stone-100 pt-2">
              <span className="block text-[10px] font-semibold text-stone-400">專案內容</span>
              <span className="mt-0.5 block line-clamp-3 whitespace-normal text-stone-600">{project.專案內容}</span>
            </span>
          ) : null}
          {project.老師備註 ? (
            <span className="mt-2 block border-t border-stone-100 pt-2">
              <span className="block text-[10px] font-semibold text-stone-400">給老師的備註</span>
              <span className="mt-0.5 block line-clamp-3 whitespace-normal text-stone-600">{project.老師備註}</span>
            </span>
          ) : null}
        </span>
      ) : null}
    </span>
  );
}

/** 總覽列表：滑鼠懸停顯示摘要（fixed，避免被 overflow 裁切） */
function OverviewHoverSummary({
  title,
  subtitle,
  fields,
  body,
  children,
  className = "",
}: {
  title: string;
  subtitle?: string;
  fields?: Array<{ label: string; value: string }>;
  body?: Array<{ label: string; value: string }>;
  children: ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; placeAbove: boolean }>({
    top: 0,
    left: 0,
    placeAbove: false,
  });
  const anchorRef = useRef<HTMLSpanElement>(null);

  const updatePos = useCallback(() => {
    const el = anchorRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const width = 288;
    const margin = 8;
    let left = r.left;
    if (left + width > window.innerWidth - margin) left = Math.max(margin, window.innerWidth - width - margin);
    const placeAbove = r.bottom + 230 > window.innerHeight - margin;
    setPos({
      top: placeAbove ? r.top - 6 : r.bottom + 6,
      left,
      placeAbove,
    });
  }, []);

  return (
    <span
      ref={anchorRef}
      className={`relative inline-flex max-w-full min-w-0 ${className}`}
      onMouseEnter={() => {
        updatePos();
        setOpen(true);
      }}
      onMouseLeave={() => setOpen(false)}
    >
      {children}
      {open ? (
        <span
          className="pointer-events-none fixed z-[80] w-72 rounded-xl border border-amber-200 bg-white p-3 text-left text-xs shadow-2xl ring-1 ring-stone-200/70"
          style={{
            top: pos.top,
            left: pos.left,
            transform: pos.placeAbove ? "translateY(-100%)" : undefined,
          }}
          role="tooltip"
        >
          <span className="mb-2 block border-b border-stone-100 pb-2">
            <span className="block text-sm font-bold leading-snug text-stone-900 whitespace-normal">{title || "—"}</span>
            {subtitle ? <span className="mt-0.5 block truncate text-[11px] text-stone-500">{subtitle}</span> : null}
          </span>
          {fields && fields.length > 0 ? (
            <span className="grid grid-cols-2 gap-x-3 gap-y-2">
              {fields.map((f) => (
                <span key={f.label} className="min-w-0">
                  <span className="block text-[10px] font-semibold text-stone-400">{f.label}</span>
                  <span className="mt-0.5 block truncate font-medium text-stone-700">{f.value || "—"}</span>
                </span>
              ))}
            </span>
          ) : null}
          {body?.map((b) =>
            b.value ? (
              <span key={b.label} className="mt-2 block border-t border-stone-100 pt-2">
                <span className="block text-[10px] font-semibold text-stone-400">{b.label}</span>
                <span className="mt-0.5 block line-clamp-4 whitespace-normal text-stone-600">{b.value}</span>
              </span>
            ) : null
          )}
        </span>
      ) : null}
    </span>
  );
}

function invoiceRowToInsertInput(row: InvoiceRow): InvoiceInsertInput {
  return {
    專案ID: row.專案ID ?? "",
    發票號碼: row.發票號碼 ?? "",
    發票日期: row.發票日期 ?? "",
    收款對象: row.收款對象 ?? "",
    發票金額含稅: row.發票金額含稅 ?? "",
    廠商預計付款日: row.廠商預計付款日 ?? "",
    廠商付款日期: row.廠商付款日期 ?? "",
    備註: row.備註 ?? "",
  };
}

function paymentRecordRowToInput(row: PaymentRecordRow): PaymentRecordInput {
  return {
    發票號碼: row.發票號碼 ?? "",
    付款日期: row.付款日期 ?? "",
    付款專案: row.付款專案 ?? "",
    付款對象: row.付款對象 ?? "",
    付款金額: row.付款金額 ?? "",
    備註: row.備註 ?? "",
    匯款類型: row.匯款類型 ?? "",
  };
}

function financeRowToUpdatePayload(row: FinanceRow): FinanceUpdateFields {
  const r = row as Record<string, string | undefined>;
  return {
    廠商付款日期: r.廠商付款日期 ?? "",
    員工分潤日期: r.員工分潤日期 ?? "",
  };
}

function isFinanceByProjectEditableColumn(_k: string): boolean {
  return false;
}

const LS_INVOICE_PREFIX = "sdh-invoice-seq-prefix";
const LS_INVOICE_PAD = "sdh-invoice-seq-pad";
const LS_INVOICE_NEXT = "sdh-invoice-seq-next";

/** 連號：前綴 + 數字（可補零）；起始與遞增皆為非負整數 */
function buildSequentialInvoiceNumbers(prefix: string, startInt: number, count: number, padDigits: number): string[] {
  if (!Number.isFinite(startInt) || count < 1) return [];
  const out: string[] = [];
  const p = prefix.trim();
  const pad = padDigits > 0 ? Math.min(32, Math.floor(padDigits)) : 0;
  for (let i = 0; i < count; i++) {
    const n = Math.floor(startInt) + i;
    if (n < 0) continue;
    const numStr = pad > 0 ? String(n).padStart(pad, "0") : String(n);
    out.push(`${p}${numStr}`);
  }
  return out;
}

function parseNumericField(v: string | null | undefined): number {
  if (v == null || String(v).trim() === "") return 0;
  const n = Number(String(v).replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : 0;
}

/** 發票金額含稅 vs 專案總金額未稅×1.05（軟警示用） */
type InvoiceAmountMismatch = {
  專案ID: string;
  專案總金額未稅: number;
  expectedTaxIncluded: number;
  actualTaxIncluded: number;
  delta: number;
};

function getInvoiceAmountMismatch(
  row: { 專案ID?: string | null; 發票金額含稅?: string | null },
  untaxedByProjectId: Map<string, number> | ReadonlyMap<string, number>
): InvoiceAmountMismatch | null {
  const pid = String(row.專案ID ?? "").trim();
  if (!pid) return null;
  const untaxed = untaxedByProjectId.get(pid);
  if (untaxed == null || !Number.isFinite(untaxed) || untaxed <= 0) return null;
  const expectedStr = projectUntaxedToInvoiceTaxIncluded(untaxed);
  if (!expectedStr) return null;
  const expected = Number(expectedStr);
  const actualRaw = String(row.發票金額含稅 ?? "").trim();
  if (!actualRaw) return null;
  const actual = Math.round(parseNumericField(actualRaw));
  if (!Number.isFinite(expected) || !Number.isFinite(actual)) return null;
  if (actual === expected) return null;
  return {
    專案ID: pid,
    專案總金額未稅: untaxed,
    expectedTaxIncluded: expected,
    actualTaxIncluded: actual,
    delta: actual - expected,
  };
}

function formatInvoiceAmountMismatchDetail(m: InvoiceAmountMismatch): string {
  return `預期 ${formatAmount(String(m.專案總金額未稅))}×1.05=${formatAmount(String(m.expectedTaxIncluded))}，實際 ${formatAmount(String(m.actualTaxIncluded))}`;
}

function formatInvoiceAmountMismatchNotice(m: InvoiceAmountMismatch, invoiceNo?: string): string {
  const no = String(invoiceNo ?? "").trim();
  const prefix = no ? `發票 ${no} 已儲存，但` : "已儲存，但";
  return `${prefix}發票金額與專案總金額未稅×1.05 不一致（預期 ${formatAmount(String(m.expectedTaxIncluded))}，實際 ${formatAmount(String(m.actualTaxIncluded))}）`;
}

function sumNumericColumn(rows: Array<Record<string, unknown>>, key: string): number {
  let sum = 0;
  for (const r of rows) sum += parseNumericField(r[key] as string | null | undefined);
  return sum;
}

function ListAmountSummary({ count, amount, label }: { count: number; amount: number; label: string }) {
  if (count <= 0) return null;
  return (
    <p className="mb-2 flex flex-wrap items-center justify-end gap-x-2 text-xs text-stone-600">
      <span>
        目前列表 <span className="font-semibold tabular-nums text-stone-900">{count}</span> 筆
      </span>
      <span className="hidden text-stone-300 sm:inline">|</span>
      <span>
        {label}{" "}
        <span className="text-sm font-bold tabular-nums text-amber-800">{formatAmount(String(Math.round(amount)))}</span>
      </span>
    </p>
  );
}

/** 已匯出的分潤依匯款日彙總，方便對「某一天匯了多少」。 */
function groupPayoutRowsByRemitDate(rows: PayoutRow[]): Array<{ date: string; rows: PayoutRow[]; total: number }> {
  const groups = new Map<string, PayoutRow[]>();
  for (const row of rows) {
    const date = String(row.分潤匯款日期 ?? "").trim() || "未填匯款日";
    const list = groups.get(date);
    if (list) list.push(row);
    else groups.set(date, [row]);
  }
  return [...groups.entries()]
    .map(([date, groupRows]) => ({
      date,
      rows: groupRows,
      total: groupRows.reduce((sum, row) => sum + parseNumericField(row.分潤金額), 0),
    }))
    .sort((a, b) => {
      if (a.date === "未填匯款日") return 1;
      if (b.date === "未填匯款日") return -1;
      return b.date.localeCompare(a.date);
    });
}

type InvoiceSummary = {
  rows: InvoiceRow[];
  count: number;
  totalAmount: number;
  paidAmount: number;
  unpaidAmount: number;
  status: string;
};

function buildInvoiceSummary(rows: InvoiceRow[]): InvoiceSummary {
  let totalAmount = 0;
  let paidAmount = 0;
  for (const row of rows) {
    const amount = parseNumericField(row.發票金額含稅);
    totalAmount += amount;
    if (String(row.廠商付款日期 ?? "").trim()) paidAmount += amount;
  }
  const unpaidAmount = totalAmount - paidAmount;
  const status =
    rows.length === 0
      ? "未開票"
      : paidAmount <= 0
        ? "已開票未收"
        : unpaidAmount <= 0
          ? "已收款"
          : "部分收款";
  return { rows, count: rows.length, totalAmount, paidAmount, unpaidAmount, status };
}

function invoiceSummarySearchText(summary: InvoiceSummary | undefined): string {
  if (!summary || summary.count === 0) return "未開票";
  return [
    summary.status,
    `${summary.count}張`,
    `含稅${Math.round(summary.totalAmount)}`,
    `已收${Math.round(summary.paidAmount)}`,
    `未收${Math.round(summary.unpaidAmount)}`,
  ].join(" ");
}

/** 將常見日期字串轉成 yyyy-MM-dd 供 input type="date" */
function toHtmlDateValue(raw: string | null | undefined): string {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = s.match(/^(\d{4})[/.年\-](\d{1,2})[/.月\-](\d{1,2})/);
  if (m) {
    const y = m[1];
    const mo = m[2].padStart(2, "0");
    const d = m[3].replace(/日$/, "").padStart(2, "0");
    return `${y}-${mo}-${d}`;
  }
  return "";
}

/** 展開列顯示：本地化日期或可讀原字 */
function formatPartnerDateDisplay(raw: string | null | undefined): string {
  const s = String(raw ?? "").trim();
  if (!s) return "—";
  const iso = toHtmlDateValue(s);
  if (iso) {
    const d = new Date(`${iso}T12:00:00`);
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleDateString("zh-TW", { year: "numeric", month: "2-digit", day: "2-digit" });
    }
  }
  return s;
}

function masterRowUntaxedTotal(row: MasterRow): number {
  return parseNumericField(row.專案總金額未稅);
}

function masterRowCostSum(row: MasterRow): number {
  /** 總覽成本的專案部分：專案額外成本 + KOL 費用。分潤另計。 */
  return parseNumericField(row.專案成本) + parseNumericField(row.KOL費用未稅);
}

/** 產生專案ID：SDH-YYYYMMDD-HHmmss-XX（XX 為 2 碼隨機，避免同秒多筆衝突） */
function generateProjectId(): string {
  const now = new Date();
  const Y = now.getFullYear();
  const M = String(now.getMonth() + 1).padStart(2, "0");
  const D = String(now.getDate()).padStart(2, "0");
  const h = String(now.getHours()).padStart(2, "0");
  const m = String(now.getMinutes()).padStart(2, "0");
  const s = String(now.getSeconds()).padStart(2, "0");
  const rand = Math.random().toString(36).slice(2, 4).toUpperCase();
  return `SDH-${Y}${M}${D}-${h}${m}${s}-${rand}`;
}

type MasterCreateFormState = {
  專案ID: string;
  專案名稱: string;
  專案類型: string;
  專案狀態: string;
  長期案: boolean;
  母專案ID: string;
  合約連結: string;
  狀態確認日期: string;
  開案日期: string;
  廠商預計付款日: string;
  專案總金額未稅: string;
  專案營收: string;
  專案成本: string;
  KOL費用未稅: string;
  KOL應收額外成本: string;
  KOL名稱: string;
  經紀人: string;
  主管: string;
  KOL開發者: string;
  專案費用類型: string;
  廠商名稱: string;
  統一編號: string;
  收件人Email: string;
  發票品名: string;
  專案資料夾: string;
  專案BDPM: string;
  專案BDPM分潤成數: string;
  專案引薦人: string;
  專案引薦人分潤成數: string;
  專案開發人: string;
  專案開發人分潤成數: string;
  專案管理員: string;
  專案管理員分潤成數: string;
  執行管理員: string;
  執行管理員分潤成數: string;
  直屬主管: string;
  直屬主管分潤成數: string;
  專案內容: string;
  備註: string;
  老師備註: string;
};

/** 空白新增表單（開案日／狀態確認日預設今天；分潤成數帶系統預設） */
function emptyMasterCreateForm(payoutDefaults: Record<string, string>, 專案類型 = ""): MasterCreateFormState {
  const today = new Date().toISOString().slice(0, 10);
  return {
    專案ID: generateProjectId(),
    專案名稱: "",
    專案類型,
    專案狀態: "進行中",
    長期案: false,
    母專案ID: "",
    合約連結: "",
    狀態確認日期: today,
    開案日期: today,
    廠商預計付款日: "",
    專案總金額未稅: "",
    專案營收: "",
    專案成本: "",
    KOL費用未稅: "",
    KOL應收額外成本: "",
    KOL名稱: "",
    經紀人: "",
    主管: "",
    KOL開發者: "",
    專案費用類型: "",
    廠商名稱: "",
    統一編號: "",
    收件人Email: "",
    發票品名: "",
    專案資料夾: "",
    專案BDPM: "",
    專案BDPM分潤成數: payoutDefaults.專案BDPM分潤成數 ?? "",
    專案引薦人: "",
    專案引薦人分潤成數: payoutDefaults.專案引薦人分潤成數 ?? "",
    專案開發人: "",
    專案開發人分潤成數: payoutDefaults.專案開發人分潤成數 ?? "",
    專案管理員: "",
    專案管理員分潤成數: payoutDefaults.專案管理員分潤成數 ?? "",
    執行管理員: "",
    執行管理員分潤成數: payoutDefaults.執行管理員分潤成數 ?? "",
    直屬主管: "",
    直屬主管分潤成數: "",
    專案內容: "",
    備註: "",
    老師備註: "",
  };
}

/**
 * 從既有專案複製成「新增草稿」：新專案ID、金額全空、母專案清空、開案日／狀態確認日今天、狀態預設進行中。
 * 不連動任務／財務／發票／分潤。
 */
function buildMasterCreateFormFromCopy(
  source: MasterRow,
  _payoutDefaults: Record<string, string>
): MasterCreateFormState {
  const today = new Date().toISOString().slice(0, 10);
  return {
    專案ID: generateProjectId(),
    專案名稱: String(source.專案名稱 ?? "").trim(),
    專案類型: String(source.專案類型 ?? "").trim(),
    專案狀態: "進行中",
    長期案: Boolean(source.長期案),
    母專案ID: "",
    合約連結: String(source.合約連結 ?? "").trim(),
    狀態確認日期: today,
    開案日期: today,
    廠商預計付款日: "",
    專案總金額未稅: "",
    專案營收: "",
    專案成本: "",
    KOL費用未稅: "",
    KOL應收額外成本: "",
    KOL名稱: String(source.KOL名稱 ?? "").trim(),
    經紀人: "",
    主管: "",
    KOL開發者: "",
    專案費用類型: String(source.專案費用類型 ?? "").trim(),
    廠商名稱: String(source.廠商名稱 ?? "").trim(),
    統一編號: String(source.統一編號 ?? "").trim(),
    收件人Email: String(source.收件人Email ?? "").trim(),
    發票品名: String(source.發票品名 ?? "").trim(),
    專案資料夾: String(source.專案資料夾 ?? "").trim(),
    專案BDPM: "",
    專案BDPM分潤成數: "",
    專案引薦人: "",
    專案引薦人分潤成數: "",
    專案開發人: "",
    專案開發人分潤成數: "",
    專案管理員: "",
    專案管理員分潤成數: "",
    執行管理員: "",
    執行管理員分潤成數: "7.5%",
    直屬主管: "",
    直屬主管分潤成數: "",
    專案內容: String(source.專案內容 ?? "").trim(),
    備註: String(source.備註 ?? "").trim(),
    老師備註: String(source.老師備註 ?? "").trim(),
  };
}

const OVERVIEW_SCOPE_STORAGE_KEY = "sdh-dashboard-overview-scope";

/** 大總表上與「這個人與專案有關」可能對得上的欄位（姓名／Email 需與 Users 一致） */
const MASTER_RELATED_FIELD_KEYS = ["專案BDPM", "專案引薦人", "專案開發人", "專案管理員", "執行管理員", "直屬主管", "KOL名稱", "經紀人", "主管", "KOL開發者"] as const;

/** 大總表先不顯示這些區塊，資料與表單留著。用 boolean 讓型別檢查仍走得到裡面。 */
const showHiddenMasterBlocks = false as boolean;

function stampNewProjectPm(
  form: MasterCreateFormState,
  pmName: string,
  supervisor: string,
  openerIsSupervisor: boolean
): MasterCreateFormState {
  const boss = projectSupervisorForOpener(pmName, supervisor, openerIsSupervisor);
  return {
    ...form,
    執行管理員: pmName.trim(),
    執行管理員分潤成數: "7.5%",
    直屬主管: boss,
    直屬主管分潤成數: boss ? "2.5%" : "",
  };
}

/** 列表不顯示；僅專案詳情內、且相關人員／全權角色可見 */
const MASTER_LIST_HIDDEN_AMOUNT_KEYS = new Set([
  "專案總金額未稅",
  "專案營收",
  "專案成本",
  "KOL費用未稅",
  "KOL應收額外成本",
]);

/** 列表精簡隱藏（詳情／新增編輯仍可填）；KOL 名稱改顯示於「專案名稱」下方 */
const MASTER_LIST_HIDDEN_KEYS = new Set([
  ...MASTER_LIST_HIDDEN_AMOUNT_KEYS,
  "KOL名稱",
  "專案費用類型",
  "廠商名稱",
  "統一編號",
  "收件人Email",
  "發票品名",
  "廠商預計付款日",
  "專案引薦人",
  /** 結案會進「已結案」分頁；列表不必再佔一欄下拉 */
  "專案狀態",
  /** 負責人改於詳情編輯；列表改顯示內容與備註 */
  "專案開發人",
  "專案BDPM",
  "專案管理員",
  "執行管理員",
  "經紀人",
  "主管",
  "KOL開發者",
]);

/** 大總表列表合成欄：專案內容 + 備註同一格 */
const MASTER_LIST_CONTENT_NOTES_KEY = "內容與備註";

/**
 * 大總表可讀性：僅列斑馬紋（不加欄位交錯底色，避免直條「五花八門」）。
 * sticky 欄必須與列同色（不可寫死 bg-white），否則橫向捲動時斑馬紋會被蓋掉。
 * hover 用琥珀色，不用灰，避免像「選中變灰」。
 */
function masterListRowSurface(
  rowIndex: number,
  lifecycleClosed: boolean,
  opts?: { nested?: boolean }
) {
  if (opts?.nested) {
    return {
      row: "group",
      base: "bg-sky-50/80",
      sticky: "bg-[#e8f3fa]",
      hover: "group-hover:bg-sky-100/90",
    };
  }
  const odd = rowIndex % 2 === 1;
  if (lifecycleClosed) {
    return odd
      ? {
          row: "group",
          base: "bg-stone-50",
          sticky: "bg-[#f7f6f4]",
          hover: "group-hover:bg-amber-50",
        }
      : {
          row: "group",
          base: "bg-white",
          sticky: "bg-white",
          hover: "group-hover:bg-amber-50/80",
        };
  }
  return odd
    ? {
        row: "group",
        base: "bg-amber-50/50",
        sticky: "bg-[#faf7f2]",
        hover: "group-hover:bg-amber-100/70",
      }
    : {
        row: "group",
        base: "bg-white",
        sticky: "bg-white",
        hover: "group-hover:bg-amber-50",
      };
}

function fieldMatchesUser(val: string | null | undefined, userName: string, userEmail: string): boolean {
  const v = String(val ?? "").trim();
  if (!v) return false;
  return v === userName || v === userEmail;
}

function isMasterRowRelatedToUser(
  row: MasterRow,
  userName: string,
  userEmail: string,
  projectIdsFromMyTasks: Set<string>,
  partnerByKolName: Map<string, PartnerRow>
): boolean {
  if (!userName && !userEmail) return false;
  if (isPayoutModeB(String(row.專案類型 ?? ""))) {
    if (fieldMatchesUser(row.專案開發人, userName, userEmail)) return true;
  } else {
    if (fieldMatchesUser(row.專案引薦人, userName, userEmail)) return true;
  }

  if (isPayoutModeB(String(row.專案類型 ?? ""))) {
    if (fieldMatchesUser(row.經紀人, userName, userEmail)) return true;
    if (fieldMatchesUser(row.主管, userName, userEmail)) return true;
    if (fieldMatchesUser(row.KOL開發者, userName, userEmail)) return true;
    if (!String(row.KOL開發者 ?? "").trim()) {
      const p = partnerByKolName.get(String(row.KOL名稱 ?? "").trim());
      if (fieldMatchesUser(p?.KOL開發者, userName, userEmail)) return true;
    }
  } else {
    for (const key of ["專案BDPM", "專案管理員", "執行管理員"] as const) {
      const cell = row[key as keyof MasterRow] as string | null | undefined;
      if (fieldMatchesUser(cell, userName, userEmail)) return true;
    }
  }

  for (const key of MASTER_RELATED_FIELD_KEYS) {
    const cell = row[key as keyof MasterRow] as string | null | undefined;
    if (fieldMatchesUser(cell, userName, userEmail)) return true;
  }
  const pid = String(row.專案ID ?? "").trim();
  return Boolean(pid && projectIdsFromMyTasks.has(pid));
}

/** 依財務列衍生：待結帳／待分潤／已分潤（無財務列時顯示 —） */
function financeProgressShortLabel(f: FinanceRow | undefined): string {
  if (!f) return "—";
  const v = String(f.廠商付款日期 ?? "").trim();
  const e = String(f.員工分潤日期 ?? "").trim();
  if (!v) return "待結帳";
  if (!e) return "待分潤";
  return "已分潤";
}

function financeProgressDetail(f: FinanceRow | undefined): string {
  if (!f) return "尚無財務列或無法對應專案";
  const v = String(f.廠商付款日期 ?? "").trim();
  const e = String(f.員工分潤日期 ?? "").trim();
  if (!v) return "財務尚未填廠商付款日期（視同廠商未付款）";
  if (!e) return "廠商已付款；財務尚未填員工分潤日期（公司未匯出分潤）";
  return `廠商付款日：${v}；員工分潤日：${e}`;
}

function financeProgressBadgeClass(short: string): string {
  if (short === "待結帳") return "bg-stone-200 text-stone-700";
  if (short === "待分潤") return "bg-amber-100 text-amber-900 ring-1 ring-amber-300/60";
  if (short === "已分潤") return "bg-emerald-100 text-emerald-800 ring-1 ring-emerald-300/50";
  return "bg-stone-100 text-stone-500";
}

/** 分潤表三態：廠商是否已付以財務表為準；分潤匯款日期仍看每一列 */
type PayoutWorkflowTabKey = "pending_vendor" | "pending_payout" | "settled";

function payoutVendorPaidDate(row: PayoutRow, financeByProjectId?: Map<string, FinanceRow>): string {
  const pid = String(row.專案ID ?? "").trim();
  const fromFinance = pid ? String(financeByProjectId?.get(pid)?.廠商付款日期 ?? "").trim() : "";
  if (fromFinance) return fromFinance;
  return String(row.廠商付款日期 ?? "").trim();
}

/** 畫面用：廠商付款日改讀財務表。財務沒有日期時才沿用分潤列上的副本。 */
function payoutRowForDisplay(row: PayoutRow, financeByProjectId: Map<string, FinanceRow>): PayoutRow {
  const vendorPaid = payoutVendorPaidDate(row, financeByProjectId);
  if (vendorPaid === String(row.廠商付款日期 ?? "").trim()) return row;
  return { ...row, 廠商付款日期: vendorPaid || undefined };
}

function payoutRowWorkflowStage(row: PayoutRow, financeByProjectId?: Map<string, FinanceRow>): PayoutWorkflowTabKey {
  const vendorIn = payoutVendorPaidDate(row, financeByProjectId);
  const empOut = String(row.分潤匯款日期 ?? "").trim();
  if (empOut) return "settled";
  if (vendorIn) return "pending_payout";
  return "pending_vendor";
}

/** 分潤表去重：同專案同一人只保留分潤成數最高的一列 */
function dedupePayoutRows(rows: PayoutRow[]): PayoutRow[] {
  if (!rows.length) return rows;
  const groupByPid = new Map<string, PayoutRow[]>();
  const pidOrder: string[] = [];
  for (const r of rows) {
    const pid = String(r.專案ID ?? "").trim();
    if (!pid) continue;
    if (!groupByPid.has(pid)) {
      groupByPid.set(pid, []);
      pidOrder.push(pid);
    }
    groupByPid.get(pid)!.push(r);
  }

  const out: PayoutRow[] = [];
  for (const pid of pidOrder) {
    out.push(...applyHighestRatePerRecipient(groupByPid.get(pid) ?? []));
  }
  return out;
}

/** 大總表儲存格：模式 B 經紀人為大總表手填；主管／KOL開發者由合作夥伴依 KOL 名稱帶出；模式 A 不顯示該三欄（回傳空字串） */
function masterTableCellText(
  row: MasterRow,
  colKey: string,
  partnerByKolName: Map<string, PartnerRow>,
  financeByProjectId?: Map<string, FinanceRow>,
  invoiceSummaryByProjectId?: Map<string, InvoiceSummary>
): string {
  const pid = String(row.專案ID ?? "").trim();
  if (colKey === "款項進度") {
    return financeProgressShortLabel(pid ? financeByProjectId?.get(pid) : undefined);
  }
  if (colKey === "發票摘要") {
    return invoiceSummarySearchText(pid ? invoiceSummaryByProjectId?.get(pid) : undefined);
  }
  const modeB = isPayoutModeB(String(row.專案類型 ?? ""));
  if (colKey === "經紀人") {
    if (!modeB) return "";
    return String(row.經紀人 ?? "").trim();
  }
  if (colKey === "主管") {
    if (!modeB) return "";
    return String(row.主管 ?? "").trim();
  }
  if (colKey === "KOL開發者") {
    if (!modeB) return "";
    const fromMaster = String((row as MasterRow)[colKey as keyof MasterRow] ?? "").trim();
    if (fromMaster) return fromMaster;
    const p = partnerByKolName.get(String(row.KOL名稱 ?? "").trim());
    return String(p?.[colKey as keyof PartnerRow] ?? "").trim();
  }
  if (colKey === "專案BDPM" || colKey === "專案管理員" || colKey === "執行管理員") {
    if (modeB) return "";
    return String((row as unknown as Record<string, unknown>)[colKey] ?? "").trim();
  }
  if (colKey === "專案引薦人") {
    if (modeB) return "";
    return String(row.專案引薦人 ?? "").trim();
  }
  if (colKey === "專案開發人") {
    if (!modeB) return "";
    return String(row.專案開發人 ?? "").trim();
  }
  if (colKey === "專案營收") {
    return calc專案營收(row.專案總金額未稅, row.專案成本, row.KOL費用未稅);
  }
  return String((row as unknown as Record<string, unknown>)[colKey] ?? "").trim();
}

/** 大總表：分潤模式 A 專用欄（與模式 B 互斥顯示於同表時） */
const MASTER_PAYOUT_MODE_A_COL_KEYS = new Set(["專案BDPM", "專案管理員", "執行管理員"]);
/** 大總表：分潤模式 B 專用欄 */
const MASTER_PAYOUT_MODE_B_COL_KEYS = new Set(["經紀人", "主管", "KOL開發者"]);
/** 模式 A 專用：專案引薦人（製作／活動） */
const MASTER_PAYOUT_MODE_A_ONLY_COL_KEYS = new Set(["專案引薦人"]);
/** 模式 B 專用：專案開發人（廣告業配） */
const MASTER_PAYOUT_MODE_B_ONLY_COL_KEYS = new Set(["專案開發人"]);

/** 系統設定「分潤成數預設」：模式 B 輸入框顯示標籤（JSON key 仍為 master_payout_defaults 既有鍵名） */
const MASTER_PAYOUT_MODE_B_CONFIG_LABELS: Partial<Record<string, string>> = {
  專案開發人分潤成數: "專案開發人",
  KOL開發者分潤成數: "KOL開發者",
};

/** 進行中：排除明顯已結案／完成狀態（空狀態視為進行中） */
function isProjectInProgress(專案狀態: string | null | undefined): boolean {
  const s = String(專案狀態 ?? "").trim();
  if (!s) return true;
  const lower = s.toLowerCase();
  if (lower.includes("結案") || lower.includes("完結") || lower === "完成" || lower.includes("已結束")) return false;
  return true;
}

/**
 * 母／子案生命週期歸屬：
 * - 有母專案且找得到母案 → 跟母案走（母案進行中：已結案子案仍留在進行中；母案已結案：未結案子案一併歸已結案）
 * - 無母專案或找不到母案 → 依自身狀態
 */
function effectiveMasterInProgress(
  row: MasterRow,
  byProjectId: Map<string, MasterRow>
): boolean {
  const parentId = String(row.母專案ID ?? "").trim();
  if (parentId) {
    const parent = byProjectId.get(parentId);
    if (parent) return isProjectInProgress(parent.專案狀態);
  }
  return isProjectInProgress(row.專案狀態);
}

/** 將 DB／試算表等來源的日期字串轉成 HTML date input 可用的 yyyy-MM-dd */
function normalizeDateForInput(raw: string | null | undefined): string {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const slash = /^(\d{4})[/.](\d{1,2})[/.](\d{1,2})/.exec(s);
  if (slash) {
    const y = slash[1];
    const m = slash[2].padStart(2, "0");
    const d = slash[3].padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  const t = Date.parse(s);
  if (!Number.isNaN(t)) {
    const d = new Date(t);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }
  return "";
}

/** 發票清冊：依發票日期排（字軌不是時間序）；表頭只切新到舊／舊到新 */
type InvoiceListDateSortMode = "dateAsc" | "dateDesc";

function applyInvoiceListSort(rows: InvoiceRow[], mode: InvoiceListDateSortMode): InvoiceRow[] {
  return sortInvoicesForLedger(rows, mode === "dateDesc" ? "desc" : "asc");
}

function taskAssigneeIsUser(t: TaskRow, userName: string, userEmail: string): boolean {
  const a = String(t.任務負責人 ?? "").trim();
  if (!a) return false;
  return a === userName || a === userEmail;
}

/** 編輯任務：是否變更「內容欄位」（不含僅勾選任務完成）→ 儲存時才寄信給負責人 */
function taskEditFormHasNotifyChanges(
  form: {
    任務名稱: string;
    任務類型: string;
    任務負責人: string;
    到期日: string;
    備註: string;
  },
  task: TaskRow
): boolean {
  const normDate = (d: string | null | undefined) => (d?.trim() ? d.trim().slice(0, 10) : "");
  return (
    form.任務名稱.trim() !== String(task.任務 ?? "").trim() ||
    form.任務類型.trim() !== String(task.任務類型 ?? "").trim() ||
    form.任務負責人.trim() !== String(task.任務負責人 ?? "").trim() ||
    form.到期日.trim() !== normDate(task.到期日) ||
    form.備註.trim() !== String(task.備註 ?? "").trim()
  );
}

type MasterTaskTemplate = {
  id: number;
  專案ID: string;
  任務名稱: string;
  任務類型?: string | null;
  負責人?: string | null;
  備註?: string | null;
  每月幾號: number;
  提前天數: number;
  啟用: boolean;
  最後觸發鍵?: string | null;
};

type MasterTaskTemplateDraft = {
  任務名稱: string;
  負責人: string;
  備註: string;
  每月幾號: string;
  提前天數: string;
  啟用: boolean;
};

function computeNextTemplateTriggerDateText(dayOfMonth: number, leadDays: number): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  const buildTrigger = (year: number, month0: number) => {
    const dueDay = Math.min(Math.max(1, dayOfMonth), new Date(year, month0 + 1, 0).getDate());
    const dueDate = new Date(year, month0, dueDay);
    const trigger = new Date(dueDate);
    trigger.setDate(trigger.getDate() - Math.max(0, leadDays));
    return trigger;
  };
  let next = buildTrigger(y, m);
  const today = new Date(y, m, now.getDate());
  if (next < today) next = buildTrigger(y, m + 1);
  return next.toLocaleDateString("zh-TW", { year: "numeric", month: "2-digit", day: "2-digit" });
}

export default function DashboardPage() {
  const [me, setMe] = useState<User | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [masterList, setMasterList] = useState<MasterRow[]>([]);
  const [showCreateMaster, setShowCreateMaster] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createSimilarAckKey, setCreateSimilarAckKey] = useState("");
  const [editSimilarAckKey, setEditSimilarAckKey] = useState("");
  /** 複製來源提示（僅 UI；送出仍走一般新增） */
  const [createMasterCopyFromLabel, setCreateMasterCopyFromLabel] = useState<string | null>(null);
  const [createForm, setCreateForm] = useState<MasterCreateFormState>(() =>
    emptyMasterCreateForm({
      專案BDPM分潤成數: "",
      專案引薦人分潤成數: "",
      專案開發人分潤成數: "",
      專案管理員分潤成數: "",
      執行管理員分潤成數: "",
    })
  );
  const [selectedMaster, setSelectedMaster] = useState<MasterRow | null>(null);
  const [masterDetailHost, setMasterDetailHost] = useState<HTMLDivElement | null>(null);
  const [masterDetailPane, setMasterDetailPane] = useState<"project" | "tasks">("project");
  const [isEditingMaster, setIsEditingMaster] = useState(false);
  const [masterEditLogs, setMasterEditLogs] = useState<MasterEditLogItem[]>([]);
  const [masterEditLogsLoading, setMasterEditLogsLoading] = useState(false);
  const [masterEditLogsOpen, setMasterEditLogsOpen] = useState(false);
  const [masterEditLogsLoadedFor, setMasterEditLogsLoadedFor] = useState("");
  const masterEditLogRequestRef = useRef("");
  const [showDeleteMasterConfirm, setShowDeleteMasterConfirm] = useState(false);
  const [deletingMaster, setDeletingMaster] = useState(false);
  const [savingMaster, setSavingMaster] = useState(false);
  const [saveMasterError, setSaveMasterError] = useState<string | null>(null);
  const [masterTaskTemplates, setMasterTaskTemplates] = useState<MasterTaskTemplate[]>([]);
  const [masterTaskTemplatesLoading, setMasterTaskTemplatesLoading] = useState(false);
  const [masterTaskTemplatesSaving, setMasterTaskTemplatesSaving] = useState(false);
  const [masterTaskTemplatesRunning, setMasterTaskTemplatesRunning] = useState(false);
  const [masterTaskTemplatesError, setMasterTaskTemplatesError] = useState<string | null>(null);
  const [deletingMasterTaskTemplateId, setDeletingMasterTaskTemplateId] = useState<number | null>(null);
  const [pendingDeleteMasterTaskTemplate, setPendingDeleteMasterTaskTemplate] = useState<MasterTaskTemplate | null>(null);
  const [masterTaskTemplateDrafts, setMasterTaskTemplateDrafts] = useState<Record<number, MasterTaskTemplateDraft>>({});
  const [showCreateMasterTaskTemplateForm, setShowCreateMasterTaskTemplateForm] = useState(false);
  const [editingMasterTaskTemplateId, setEditingMasterTaskTemplateId] = useState<number | null>(null);
  const [newMasterTaskTemplateForm, setNewMasterTaskTemplateForm] = useState({
    任務名稱: "",
    負責人: "",
    備註: "",
    每月幾號: "1",
    提前天數: "0",
  });
  const [inlineStatusSavingId, setInlineStatusSavingId] = useState<string | null>(null);
  const [inlineStatusError, setInlineStatusError] = useState<string | null>(null);
  const [editMasterForm, setEditMasterForm] = useState(() => ({
    專案名稱: "",
    專案類型: "",
    專案狀態: "",
    長期案: false,
    母專案ID: "",
    合約連結: "",
    狀態確認日期: "",
    開案日期: "",
    廠商預計付款日: "",
    專案資料夾: "",
    專案總金額未稅: "",
    專案營收: "",
    專案成本: "",
    KOL費用未稅: "",
    KOL應收額外成本: "",
    專案費用類型: "",
    KOL名稱: "",
    經紀人: "",
    主管: "",
    KOL開發者: "",
    廠商名稱: "",
    統一編號: "",
    收件人Email: "",
    發票品名: "",
    專案BDPM: "",
    專案BDPM分潤成數: "",
    專案引薦人: "",
    專案引薦人分潤成數: "",
    專案開發人: "",
    專案開發人分潤成數: "",
    專案管理員: "",
    專案管理員分潤成數: "",
    執行管理員: "",
    執行管理員分潤成數: "",
    直屬主管: "",
    直屬主管分潤成數: "",
    專案內容: "",
    備註: "",
    老師備註: "",
  }));
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [partners, setPartners] = useState<PartnerRow[]>([]);
  /** GET /api/partners 回傳的 partnersError：精確欄位查詢失敗或 DB 結構不符 */
  const [partnersLoadError, setPartnersLoadError] = useState<string | null>(null);
  const [expandedProjectId, setExpandedProjectId] = useState<string | null>(null);
  /** 大總表：哪些母案已展開子專案縮排列（預設收合） */
  const [expandedMasterTreeIds, setExpandedMasterTreeIds] = useState<string[]>([]);
  /** 大總表展開任務：預設只看進行中，避免母／子案任務一次全攤 */
  const [expandedTasksShowCompleted, setExpandedTasksShowCompleted] = useState(false);
  const [addingTaskFor, setAddingTaskFor] = useState<string | null>(null);
  const [newTaskForm, setNewTaskForm] = useState({ 任務名稱: "", 任務類型: "", 任務負責人: "", 到期日: "", 備註: "" });
  const [addingTask, setAddingTask] = useState(false);
  const [addTaskError, setAddTaskError] = useState<string | null>(null);
  const [selectedTask, setSelectedTask] = useState<TaskRow | null>(null);
  const [editTaskForm, setEditTaskForm] = useState({ 任務名稱: "", 任務類型: "", 任務負責人: "", 到期日: "", 任務完成: false, 備註: "" });
  const [savingTask, setSavingTask] = useState(false);
  const [saveTaskError, setSaveTaskError] = useState<string | null>(null);
  const [remindingTaskId, setRemindingTaskId] = useState<string | null>(null);
  const [pendingDeleteTask, setPendingDeleteTask] = useState<TaskRow | null>(null);
  const [deletingTaskId, setDeletingTaskId] = useState<string | null>(null);
  const [tasksSortMode, setTasksSortMode] = useState<TasksSortMode>("dueAsc");
  const [taskCompleteBusyId, setTaskCompleteBusyId] = useState<string | null>(null);
  const [assignNextSourceTask, setAssignNextSourceTask] = useState<TaskRow | null>(null);
  const [assignNextForm, setAssignNextForm] = useState({
    任務名稱: "",
    任務類型: "",
    任務負責人: "",
    到期日: "",
    備註: "",
  });
  const [assignNextSaving, setAssignNextSaving] = useState(false);
  const [assignNextError, setAssignNextError] = useState<string | null>(null);
  const [masterKolInvoiceForm, setMasterKolInvoiceForm] = useState({
    KOL發票號碼: "",
    KOL發票日期: "",
    KOL發票金額: "",
    KOL發票備註: "",
  });
  const [masterKolInvoiceSaving, setMasterKolInvoiceSaving] = useState(false);
  const [masterKolInvoiceNotice, setMasterKolInvoiceNotice] = useState<string | null>(null);
  /** 同 KOL、尚未填發票號碼的其他專案（後台可套用同一張發票） */
  const [masterKolInvoiceApplyCandidates, setMasterKolInvoiceApplyCandidates] = useState<
    Array<{ 專案ID: string; 專案名稱: string }>
  >([]);
  const [masterKolInvoiceApplyToOthers, setMasterKolInvoiceApplyToOthers] = useState(false);
  const [tasksSectionViewMode, setTasksSectionViewMode] = useState<"list" | "byAssignee">("list");
  const [workloadDrill, setWorkloadDrill] = useState<{ assigneeLabel: string; kind: WorkloadDrillKind } | null>(null);
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [changePasswordForm, setChangePasswordForm] = useState({ currentPassword: "", newPassword: "", confirmPassword: "" });
  const [changingPassword, setChangingPassword] = useState(false);
  const [changePasswordError, setChangePasswordError] = useState<string | null>(null);
  const [changePasswordMessage, setChangePasswordMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [needsAuth, setNeedsAuth] = useState(false);
  const [sessionEndNotice, setSessionEndNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedUserForVisibility, setSelectedUserForVisibility] = useState<User | null>(null);
  const [visibilityTables, setVisibilityTables] = useState<string[]>([]);
  const [visibilityColumns, setVisibilityColumns] = useState<Record<string, string[]>>({});
  const [savingVisibility, setSavingVisibility] = useState(false);
  const [visibilityError, setVisibilityError] = useState<string | null>(null);
  const [editUserForm, setEditUserForm] = useState<{ name: string; role: string; dept: string; scope: string; 直屬主管: string }>({ name: "", role: "", dept: "", scope: "", 直屬主管: "" });
  const [userSettingsTab, setUserSettingsTab] = useState<"profile" | "password" | "visibility">("profile");
  const [resetPasswordForm, setResetPasswordForm] = useState({ password: "", confirm: "" });
  const [savingResetPassword, setSavingResetPassword] = useState(false);
  const [resetPasswordNotice, setResetPasswordNotice] = useState<string | null>(null);
  const [savingUser, setSavingUser] = useState(false);
  const [editUserError, setEditUserError] = useState<string | null>(null);
  const [profileSavedHint, setProfileSavedHint] = useState<string | null>(null);
  const [myVisibility, setMyVisibility] = useState<{
    tables: string[];
    columns: Record<string, string[]>;
    /** null = 依①角色總覽指標設定 */
    overview_kpis?: string[] | null;
  } | null>(null);
  /** 使用者視角預覽（真實登入不變；僅套用目標可見性，唯讀） */
  const [previewTarget, setPreviewTarget] = useState<{
    user: User;
    visibility: {
      tables: string[];
      columns: Record<string, string[]>;
      overview_kpis?: string[] | null;
    };
  } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  /** 帳號視角側欄：員工／老師分頁與搜尋 */
  const [userPerspectiveKind, setUserPerspectiveKind] = useState<"staff" | "kol">("staff");
  const [userPerspectiveSearch, setUserPerspectiveSearch] = useState("");
  /** Dashboard 分頁目前排序（拖曳用），null 代表沿用預設順序 */
  const [tabOrder, setTabOrder] = useState<string[] | null>(null);
  const [draggingTab, setDraggingTab] = useState<string | null>(null);
  /** 董事長：總覽為「與我有關」或「全公司」（其餘角色僅與我有關） */
  const [overviewScope, setOverviewScopeState] = useState<"mine" | "company">("mine");
  const [showCreateUser, setShowCreateUser] = useState(false);
  const [createUserForm, setCreateUserForm] = useState({ email: "", name: "", password: "", role: "經紀人", dept: "", scope: "", 直屬主管: "" });
  const [creatingUser, setCreatingUser] = useState(false);
  const [createUserError, setCreateUserError] = useState<string | null>(null);
  const [showCreatePartner, setShowCreatePartner] = useState(false);
  const [createPartnerForm, setCreatePartnerForm] = useState<{
    PartnerID: string;
    類別一: string;
    類別二: string;
    類別三: string;
    合作夥伴名稱: string;
    社群網站: string;
    粉絲數: string;
    "頻道｜節目名稱": string;
    "是否有經營 私域群": boolean;
    資料夾: string;
    KOL開發者: string;
    經銷約開始日: string;
    自來件分潤: string;
    "SDH開發分件分潤": string;
    經銷約結束日: string;
    廣告經銷夥伴: boolean;
    節目製作夥伴: boolean;
    課程製作夥伴: boolean;
    Email: string;
    分級: string;
    報價: string;
  }>({
    PartnerID: "",
    類別一: "",
    類別二: "",
    類別三: "",
    合作夥伴名稱: "",
    社群網站: "",
    粉絲數: "",
    "頻道｜節目名稱": "",
    "是否有經營 私域群": false,
    資料夾: "",
    KOL開發者: "",
    經銷約開始日: "",
    自來件分潤: "",
    "SDH開發分件分潤": "",
    經銷約結束日: "",
    廣告經銷夥伴: false,
    節目製作夥伴: false,
    課程製作夥伴: false,
    Email: "",
    分級: "",
    報價: "",
  });
  const [creatingPartner, setCreatingPartner] = useState(false);
  const [createPartnerError, setCreatePartnerError] = useState<string | null>(null);
  const [showEditPartner, setShowEditPartner] = useState(false);
  /** 已上架 KOL：主從式列表選取 */
  const [selectedPartnerId, setSelectedPartnerId] = useState<string | null>(null);
  const [partnerDetailMobileOpen, setPartnerDetailMobileOpen] = useState(false);
  const [partnersGradeFilter, setPartnersGradeFilter] = useState<PartnersGradeFilter>("all");
  const [partnersCategory1Filter, setPartnersCategory1Filter] = useState("all");
  const [partnersCategory2Filter, setPartnersCategory2Filter] = useState("all");
  const [partnersListPage, setPartnersListPage] = useState(1);
  const [partnersListPageSize, setPartnersListPageSize] = useState<PartnersListPageSize>(50);
  /** 分潤表卡片：展開更多詳情的 key（row.id 或 fallback 索引） */
  const [expandedPayoutCardKey, setExpandedPayoutCardKey] = useState<string | null>(null);
  const [editPartnerForm, setEditPartnerForm] = useState<{
    PartnerID: string;
    類別一: string;
    類別二: string;
    類別三: string;
    合作夥伴名稱: string;
    社群網站: string;
    粉絲數: string;
    "頻道｜節目名稱": string;
    "是否有經營 私域群": boolean;
    資料夾: string;
    KOL開發者: string;
    經銷約開始日: string;
    自來件分潤: string;
    "SDH開發分件分潤": string;
    經銷約結束日: string;
    廣告經銷夥伴: boolean;
    節目製作夥伴: boolean;
    課程製作夥伴: boolean;
    Email: string;
    分級: string;
    報價: string;
  }>({
    PartnerID: "",
    類別一: "",
    類別二: "",
    類別三: "",
    合作夥伴名稱: "",
    社群網站: "",
    粉絲數: "",
    "頻道｜節目名稱": "",
    "是否有經營 私域群": false,
    資料夾: "",
    KOL開發者: "",
    經銷約開始日: "",
    自來件分潤: "",
    "SDH開發分件分潤": "",
    經銷約結束日: "",
    廣告經銷夥伴: false,
    節目製作夥伴: false,
    課程製作夥伴: false,
    Email: "",
    分級: "",
    報價: "",
  });
  const [savingPartner, setSavingPartner] = useState(false);
  const [partnerEditError, setPartnerEditError] = useState<string | null>(null);
  const [partnerEditLogs, setPartnerEditLogs] = useState<PartnerEditLogItem[]>([]);
  const [partnerEditLogsLoading, setPartnerEditLogsLoading] = useState(false);
  /** 編輯 Modal 開啟時的來源列 */
  const [editingPartnerSource, setEditingPartnerSource] = useState<PartnerRow | null>(null);
  /** 新增／編輯 KOL 表單：自動 PartnerID、類別與 KOL開發者下拉 */
  const [partnerFormOptions, setPartnerFormOptions] = useState<{
    nextPartnerId: string;
    categories: { 類別一: string[]; 類別二: string[]; 類別三: string[] };
    users: { name: string; email: string }[];
  } | null>(null);
  const [visibilityRules, setVisibilityRules] = useState<Record<string, string[]>>({});
  const [savingVisibilityRules, setSavingVisibilityRules] = useState(false);
  const [visibilityRulesError, setVisibilityRulesError] = useState<string | null>(null);
  const [systemConfig, setSystemConfig] = useState<{
    master_payout_defaults: Record<string, string>;
    project_types: string[];
    project_status_options?: string[];
    project_expense_type_options?: string[];
    task_type_options?: string[];
    role_visibility: Record<string, { sections: string[] }>;
    roles?: string[];
    payout_dedupe_rules?: PayoutDedupeRulesByMode;
    overview_kpi_by_role?: Record<string, string[]>;
  } | null>(null);
  const [newRoleName, setNewRoleName] = useState("");
  const [savingConfig, setSavingConfig] = useState<string | null>(null);
  const [configSaveNotice, setConfigSaveNotice] = useState<string | null>(null);
  const [payoutResyncNotice, setPayoutResyncNotice] = useState<string | null>(null);
  const [payoutResyncing, setPayoutResyncing] = useState(false);
  const [payoutClaiming, setPayoutClaiming] = useState(false);
  const [payoutClaimNotice, setPayoutClaimNotice] = useState<string | null>(null);
  const [selectedPayoutClaimIds, setSelectedPayoutClaimIds] = useState<string[]>([]);
  const [selectedPayoutWithdrawIds, setSelectedPayoutWithdrawIds] = useState<string[]>([]);
  const [savingRoles, setSavingRoles] = useState(false);
  const [showHowItWorks, setShowHowItWorks] = useState(false);
  const [invoices, setInvoices] = useState<InvoiceRow[]>([]);
  const [invoiceEditSavingId, setInvoiceEditSavingId] = useState<string | null>(null);
  const [invoiceBatchSaving, setInvoiceBatchSaving] = useState(false);
  const [invoiceEditError, setInvoiceEditError] = useState<string | null>(null);
  /** 發票金額 vs 專案未稅×1.05 軟警示（不擋存檔） */
  const [invoiceAmountMismatchNotice, setInvoiceAmountMismatchNotice] = useState<string | null>(null);
  /** 發票清冊：入帳狀態（全部／已入帳／未入帳） */
  const [invoiceLedgerTab, setInvoiceLedgerTab] = useState<InvoiceLedgerTab>("all");
  const [invoiceMonthTab, setInvoiceMonthTab] = useState("all");
  const [selectedInvoiceIds, setSelectedInvoiceIds] = useState<string[]>([]);
  const [deletingInvoiceIds, setDeletingInvoiceIds] = useState<string[]>([]);
  const [invoiceDirtyIds, setInvoiceDirtyIds] = useState<string[]>([]);
  /** 發票清冊：正在為哪一筆「再綁其他專案」 */
  const [invoiceBindExtraId, setInvoiceBindExtraId] = useState<string | null>(null);
  const [bindingInvoiceExtra, setBindingInvoiceExtra] = useState(false);
  /** 新增發票：多專案時是否依各專案「專案總金額未稅×1.05」帶入金額（預設開啟） */
  const [invoiceUseProjectAmounts, setInvoiceUseProjectAmounts] = useState(true);
  /** 入帳分類／月份：僅反映已存檔的廠商付款日期 */
  const [invoiceLedgerSnapshot, setInvoiceLedgerSnapshot] = useState<Record<string, string>>({});
  const invoicesRef = useRef<InvoiceRow[]>([]);
  const invoiceSaveInflightRef = useRef<Set<string>>(new Set());
  const invoiceSavePendingRef = useRef<Set<string>>(new Set());
  const [paymentRecords, setPaymentRecords] = useState<PaymentRecordRow[]>([]);
  const [paymentEditSavingId, setPaymentEditSavingId] = useState<string | null>(null);
  const [paymentEditError, setPaymentEditError] = useState<string | null>(null);
  const [paymentDirtyIds, setPaymentDirtyIds] = useState<string[]>([]);
  const [deletingPaymentIds, setDeletingPaymentIds] = useState<string[]>([]);
  const paymentRecordsRef = useRef<PaymentRecordRow[]>([]);
  const paymentSaveInflightRef = useRef<Set<string>>(new Set());
  const paymentSavePendingRef = useRef<Set<string>>(new Set());
  const [finance, setFinance] = useState<FinanceRow[]>([]);
  const [financeEditSaving專案ID, setFinanceEditSaving專案ID] = useState<string | null>(null);
  const [financeEditError, setFinanceEditError] = useState<string | null>(null);
  const financeRef = useRef<FinanceRow[]>([]);
  const financeSaveInflightRef = useRef<Set<string>>(new Set());
  const financeSavePendingRef = useRef<Set<string>>(new Set());
  const financeVendorSyncDoneRef = useRef(false);
  const pendingDeepLinkRef = useRef<{ project?: string; task?: string } | null>(null);
  const sessionBootstrappedRef = useRef(false);
  const [payoutList, setPayoutList] = useState<PayoutRow[]>([]);
  const [extraBonusDraftRecipient, setExtraBonusDraftRecipient] = useState("");
  const [extraBonusDraftAmount, setExtraBonusDraftAmount] = useState("");
  const [extraBonusEditingId, setExtraBonusEditingId] = useState<string | null>(null);
  const [extraBonusSaving, setExtraBonusSaving] = useState(false);
  const [extraBonusError, setExtraBonusError] = useState<string | null>(null);
  const [extraBonusOpen, setExtraBonusOpen] = useState(false);
  /** Dashboard 分頁搜尋關鍵字（各區塊獨立） */
  const [masterSearch, setMasterSearch] = useState("");
  /** 大總表：依專案類型子分頁（「全部」= 不篩類型） */
  const [masterSubTab, setMasterSubTab] = useState("全部");
  /** 大總表：進行中 / 已結案（生命週期） */
  const [masterLifecycleTab, setMasterLifecycleTab] = useState<"in_progress" | "closed">(() => {
    if (typeof window === "undefined") return "in_progress";
    try {
      const v = localStorage.getItem("sdh-master-lifecycle-tab");
      if (v === "closed" || v === "in_progress") return v;
    } catch {
      /* ignore */
    }
    return "in_progress";
  });
  /** 大總表：專案屬性篩選（長期案） */
  const [masterLongTermFilter, setMasterLongTermFilter] = useState<"all" | "long_term_only">(() => {
    if (typeof window === "undefined") return "all";
    try {
      const v = localStorage.getItem("sdh-master-long-term-filter");
      if (v === "all" || v === "long_term_only") return v;
    } catch {
      /* ignore */
    }
    return "all";
  });
  const [masterCreatedSortDirection, setMasterCreatedSortDirection] = useState<MasterCreatedSortDirection>(() => {
    if (typeof window === "undefined") return "desc";
    try {
      const v = localStorage.getItem("sdh-master-created-sort-direction");
      if (v === "asc" || v === "desc") return v;
    } catch {
      /* ignore */
    }
    return "desc";
  });
  /** 行動版：側欄抽屜；桌面：側欄收合為窄欄 */
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [partnersSearch, setPartnersSearch] = useState("");
  const [tasksSearch, setTasksSearch] = useState("");
  /** 任務分頁：看全部可見任務，或只看指派給自己（每位員工皆可用） */
  const [tasksAssigneeScope, setTasksAssigneeScope] = useState<"all" | "mine">("all");
  const [payoutSearch, setPayoutSearch] = useState("");
  const [payoutWorkflowTab, setPayoutWorkflowTab] = useState<PayoutWorkflowTabKey>("pending_vendor");
  const [financeSearch, setFinanceSearch] = useState("");
  const [paymentSubmissions, setPaymentSubmissions] = useState<PaymentSubmissionWithProject[]>([]);
  const [paymentSubmissionsSearch, setPaymentSubmissionsSearch] = useState("");
  const [invoicesSearch, setInvoicesSearch] = useState("");
  const [paymentRecordsSearch, setPaymentRecordsSearch] = useState("");
  const [tasksLifecycleTab, setTasksLifecycleTab] = useState<"in_progress" | "completed">(() => {
    if (typeof window === "undefined") return "in_progress";
    try {
      const v = localStorage.getItem("sdh-tasks-lifecycle-tab");
      if (v === "in_progress" || v === "completed") return v;
    } catch {
      /* ignore */
    }
    return "in_progress";
  });
  /** 財務分頁內：依專案列 vs 發票清冊 vs 付款記錄 */
  const [financeSubTab, setFinanceSubTab] = useState<
    | "byProject"
    | "employeePayout"
    | "kolRemittance"
    | "kolPortalView"
    | "invoices"
    | "invoiceReview"
    | "payments"
    | "collectionSubmissions"
  >("employeePayout");
  const [kolPortalPreviewOptions, setKolPortalPreviewOptions] = useState<
    Array<{ partnerId: string; partnerName: string; projectCount: number }>
  >([]);
  const [kolPortalPreviewLoading, setKolPortalPreviewLoading] = useState(false);
  const [kolPortalPreviewError, setKolPortalPreviewError] = useState<string | null>(null);
  const [kolPortalPreviewSearch, setKolPortalPreviewSearch] = useState("");
  const [financeEmployeePayoutTab, setFinanceEmployeePayoutTab] = useState<"pending" | "claimed" | "paid">("pending");
  const [financeKolRemittanceTab, setFinanceKolRemittanceTab] = useState<"pending" | "remitted">("pending");
  const [kolRemittanceItems, setKolRemittanceItems] = useState<
    Array<{
      專案ID: string;
      專案名稱: string;
      KOL名稱: string;
      PartnerID: string;
      KOL費用未稅: string;
      KOL應收額外成本: string;
      廠商付款日期: string;
      請款方式: string;
      請款憑證摘要: string;
      KOL發票號碼: string;
      KOL發票日期: string;
      勞務期間起: string;
      勞務期間迄: string;
      給付總額: string;
      實領金額: string;
      勞報下載時間?: string;
      KOL匯款日期: string;
      KOL匯款金額: string;
      結帳狀態: string;
      代墊?: boolean;
    }>
  >([]);
  const [kolRemittanceLoading, setKolRemittanceLoading] = useState(false);
  const [kolRemittanceError, setKolRemittanceError] = useState<string | null>(null);
  const [kolRemittanceSearch, setKolRemittanceSearch] = useState("");
  const [kolRemittanceSavingPid, setKolRemittanceSavingPid] = useState<string | null>(null);
  const [kolRemitDrafts, setKolRemitDrafts] = useState<
    Record<string, { 匯款日期: string; 匯款金額: string; 付款對象: string; 備註: string }>
  >({});
  const [selectedKolRemitPids, setSelectedKolRemitPids] = useState<string[]>([]);
  const [kolRemitBatchOpen, setKolRemitBatchOpen] = useState(false);
  const [kolRemitBatchDate, setKolRemitBatchDate] = useState("");
  const [kolRemitBatchSaving, setKolRemitBatchSaving] = useState(false);
  /** 代墊匯款：候選清單與表單（董事長／會計） */
  const [kolAdvanceCandidates, setKolAdvanceCandidates] = useState<
    Array<{
      專案ID: string;
      專案名稱: string;
      KOL名稱: string;
      PartnerID: string;
      KOL費用未稅: string;
      廠商付款日期: string;
      結帳狀態: string;
      預設匯款金額: string;
    }>
  >([]);
  const [kolAdvanceCandidatesLoading, setKolAdvanceCandidatesLoading] = useState(false);
  const [kolAdvanceSearch, setKolAdvanceSearch] = useState("");
  const [kolAdvanceSelectedPid, setKolAdvanceSelectedPid] = useState("");
  const [kolAdvanceForm, setKolAdvanceForm] = useState({
    匯款日期: "",
    匯款金額: "",
    付款對象: "",
    備註: "代墊：廠商尚未入帳",
    KOL發票號碼: "",
    KOL發票日期: "",
    KOL發票金額: "",
  });
  const [kolAdvanceSaving, setKolAdvanceSaving] = useState(false);
  const [financeEmployeePayoutSearch, setFinanceEmployeePayoutSearch] = useState("");
  const [financePayoutSavingIds, setFinancePayoutSavingIds] = useState<string[]>([]);
  const [selectedFinancePayoutIds, setSelectedFinancePayoutIds] = useState<string[]>([]);
  const [financePayoutEditError, setFinancePayoutEditError] = useState<string | null>(null);
  const [financeVendorResyncing, setFinanceVendorResyncing] = useState(false);
  const [financeVendorResyncMessage, setFinanceVendorResyncMessage] = useState<string | null>(null);
  /** 發票清冊排序（獨立下拉，不點表頭） */
  const [invoiceListDateSortMode, setInvoiceListDateSortMode] = useState<InvoiceListDateSortMode>("dateDesc");
  const [showInvoiceCreateModal, setShowInvoiceCreateModal] = useState(false);
  const [voidInvoiceTarget, setVoidInvoiceTarget] = useState<{
    number: string;
    statusLabel: string;
    typeLabel: string;
  } | null>(null);
  const [voidingInvoice, setVoidingInvoice] = useState(false);
  /** 按「作廢」當下才打光貿查狀態；不清冊輪詢 */
  const [checkingVoidStatusNumber, setCheckingVoidStatusNumber] = useState<string | null>(null);
  const [refreshingAmegoStatus, setRefreshingAmegoStatus] = useState(false);
  const [amegoStatusRefreshMessage, setAmegoStatusRefreshMessage] = useState<string | null>(null);
  const [showInvoicePasteImportModal, setShowInvoicePasteImportModal] = useState(false);
  const [invoicePasteText, setInvoicePasteText] = useState("");
  const [invoiceDraftRows, setInvoiceDraftRows] = useState<Array<Record<string, string>>>([]);
  const [savingInvoices, setSavingInvoices] = useState(false);
  const [invoiceCreateError, setInvoiceCreateError] = useState<string | null>(null);
  const [showPaymentCreateModal, setShowPaymentCreateModal] = useState(false);
  const [paymentDraftRows, setPaymentDraftRows] = useState<Array<Record<string, string>>>([]);
  const [savingPayments, setSavingPayments] = useState(false);
  const [paymentCreateError, setPaymentCreateError] = useState<string | null>(null);
  /** 連號精靈：前綴、起始數字、筆數、數字補零位數（空＝不補） */
  const [invoiceSeqPrefix, setInvoiceSeqPrefix] = useState("");
  const [invoiceSeqStart, setInvoiceSeqStart] = useState("1");
  const [invoiceSeqCount, setInvoiceSeqCount] = useState("3");
  const [invoiceSeqPad, setInvoiceSeqPad] = useState("");
  /** 大資料量時分段渲染，降低首屏與互動卡頓 */
  const [masterRenderCount, setMasterRenderCount] = useState(RENDER_CHUNK_SIZE);
  const [payoutRenderCount, setPayoutRenderCount] = useState(RENDER_CHUNK_SIZE);
  const [tasksRenderCount, setTasksRenderCount] = useState(RENDER_CHUNK_SIZE);
  const [financeRenderCount, setFinanceRenderCount] = useState(RENDER_CHUNK_SIZE);
  const [invoiceListPage, setInvoiceListPage] = useState(1);
  const [invoiceListPageSize, setInvoiceListPageSize] = useState<InvoiceListPageSize>(50);
  const [paymentRecordsRenderCount, setPaymentRecordsRenderCount] = useState(RENDER_CHUNK_SIZE);
  /** 讓輸入先回應，再延後套用篩選，降低卡頓 */
  const deferredMasterSearch = useDeferredValue(masterSearch);
  const deferredPartnersSearch = useDeferredValue(partnersSearch);
  const deferredTasksSearch = useDeferredValue(tasksSearch);
  const deferredPayoutSearch = useDeferredValue(payoutSearch);
  const deferredFinanceSearch = useDeferredValue(financeSearch);
  const deferredFinanceEmployeePayoutSearch = useDeferredValue(financeEmployeePayoutSearch);
  useEffect(() => {
    setSelectedFinancePayoutIds([]);
  }, [financeEmployeePayoutTab, deferredFinanceEmployeePayoutSearch]);
  const deferredKolRemittanceSearch = useDeferredValue(kolRemittanceSearch);
  const deferredInvoicesSearch = useDeferredValue(invoicesSearch);
  const deferredPaymentRecordsSearch = useDeferredValue(paymentRecordsSearch);

  const payoutDefaults = useMemo(
    () => systemConfig?.master_payout_defaults ?? MASTER_PAYOUT_DEFAULTS,
    [systemConfig]
  );
  const projectTypesOptions = useMemo(
    () => systemConfig?.project_types ?? [...PROJECT_TYPES],
    [systemConfig]
  );
  /** 大總表子分頁選項：全部 + 系統設定之專案類型 */
  const masterSubTabOptions = useMemo(() => ["全部", ...projectTypesOptions] as const, [projectTypesOptions]);
  const projectStatusOptions = useMemo(
    () => systemConfig?.project_status_options ?? [...DEFAULT_PROJECT_STATUS_OPTIONS],
    [systemConfig]
  );
  const taskTypeOptions = useMemo(
    () => systemConfig?.task_type_options ?? [...DEFAULT_TASK_TYPE_OPTIONS],
    [systemConfig]
  );
  const projectExpenseTypeOptions = useMemo(
    () => systemConfig?.project_expense_type_options ?? [...DEFAULT_PROJECT_EXPENSE_TYPE_OPTIONS],
    [systemConfig]
  );
  /** 合作夥伴（已核准）的「合作夥伴名稱」＝大總表 KOL 名稱選項 */
  const kolNameOptionsFromDb = useMemo(() => {
    const names = partners.map((p) => String(p.合作夥伴名稱 ?? "").trim()).filter(Boolean);
    return [...new Set(names)].sort((a, b) => a.localeCompare(b, "zh-Hant"));
  }, [partners]);
  /** 財務單據：用專案名稱搜尋，選到後仍寫入專案ID */
  const invoiceProjectOptions = useMemo<InvoiceProjectOption[]>(() => {
    const byId = new Map<string, InvoiceProjectOption>();
    for (const m of masterList) {
      const id = String(m.專案ID ?? "").trim();
      if (!id || byId.has(id)) continue;
      const name = String(m.專案名稱 ?? "").trim();
      byId.set(id, {
        id,
        name,
        searchText: `${name} ${id}`.trim(),
      });
    }
    return [...byId.values()].sort((a, b) => {
      const byName = invoiceProjectDisplayName(a, a.id).localeCompare(invoiceProjectDisplayName(b, b.id), "zh-TW");
      return byName || a.id.localeCompare(b.id, "zh-TW");
    });
  }, [masterList]);
  /** 專案ID → 專案總金額未稅（發票金額差異比對） */
  const masterUntaxedByProjectId = useMemo(() => {
    const map = new Map<string, number>();
    for (const m of masterList) {
      const id = String(m.專案ID ?? "").trim();
      if (id) map.set(id, masterRowUntaxedTotal(m));
    }
    return map;
  }, [masterList]);
  const invoicePasteImport = useMemo(() => parseInvoiceImportText(invoicePasteText), [invoicePasteText]);
  /** 刪除專案確認視窗：連動筆數（任務、分潤列） */
  const masterDeleteRelatedCounts = useMemo(() => {
    if (!selectedMaster) return { tasks: 0, payouts: 0 };
    const pid = String(selectedMaster.專案ID ?? "").trim();
    const tasksN = tasks.filter((t) => String(t.專案ID ?? "").trim() === pid).length;
    const payoutsN = payoutList.filter((p) => String(p.專案ID ?? "").trim() === pid).length;
    return { tasks: tasksN, payouts: payoutsN };
  }, [selectedMaster, tasks, payoutList]);
  const selectedMasterExtraBonuses = useMemo(() => {
    if (!extraBonusOpen || !selectedMaster) return [] as PayoutRow[];
    const pid = String(selectedMaster.專案ID ?? "").trim();
    if (!pid) return [];
    return payoutList.filter(
      (p) => String(p.專案ID ?? "").trim() === pid && isExtraBonusPayoutType(p.分潤類型)
    );
  }, [extraBonusOpen, selectedMaster, payoutList]);
  const selectedMasterHasInvoices = useMemo(() => {
    if (!selectedMaster) return false;
    const pid = String(selectedMaster.專案ID ?? "").trim();
    if (!pid) return false;
    return invoices.some((inv) => String(inv.專案ID ?? "").trim() === pid);
  }, [selectedMaster, invoices]);
  /** 欄位標籤快取：避免 render 期間大量 .find() */
  const tableColumnLabels = useMemo(() => {
    const byTable: Record<string, Record<string, string>> = {};
    for (const [tableKey, cols] of Object.entries(TABLE_COLUMNS)) {
      byTable[tableKey] = Object.fromEntries(cols.map((c) => [c.key, c.label]));
    }
    return byTable;
  }, []);

  /** 角色列表：優先使用系統設定（DB），無則用 config 預設；一律附帶 KOL（訪客入口），避免舊 DB 未列而選不到 */
  const displayRoles = useMemo(() => {
    const base = systemConfig?.roles?.length ? systemConfig.roles : [...ROLES];
    return base.includes("KOL") ? base : [...base, "KOL"];
  }, [systemConfig?.roles]);

  const kolPartnerScopeOptions = useMemo(() => kolPartnerSelectOptions(partners), [partners]);

  /** 專案權限設定：預設 create = 所有角色；update = 編輯金額／數字；delete = 董事長 + 管理者 */
  const rolePermissions = useMemo(() => {
    const roles = displayRoles;
    const defaultCreate = roles;
    const defaultAdmin = roles.filter((r) => r === "董事長" || r === "管理者");
    const defaultUpdateDelete = defaultAdmin.length ? defaultAdmin : roles;
    const fromConfig = (systemConfig as unknown as { role_permissions?: { master?: { create?: string[]; update?: string[]; delete?: string[] } } })?.role_permissions;
    const masterPerms = fromConfig?.master ?? {};
    const norm = (arr: string[] | undefined, fallback: string[]) =>
      (arr && arr.length ? arr : fallback).filter((r) => roles.includes(r));
    return {
      master: {
        create: norm(masterPerms.create, defaultCreate),
        update: norm(masterPerms.update, defaultUpdateDelete),
        delete: norm(masterPerms.delete, defaultUpdateDelete),
      },
    };
  }, [displayRoles, systemConfig]);

  /** 員工後台人員姓名（排除角色 KOL；KOL 僅使用 /kol 老師入口） */
  const employeeUserNames = useMemo(() => buildEmployeeUserNames(users), [users]);

  /** 董事長／管理者可為使用者設定可見範圍、調整系統設定 */
  const canManageVisibility = Boolean(me && ["董事長", "管理者"].includes(me.role));
  const isPreviewMode = Boolean(previewTarget);
  /** 預覽中不可改設定／寫入；入口按鈕仍用 canManageVisibility */
  const canEditVisibility = canManageVisibility && !isPreviewMode;
  /** 列級／分頁可見性以預覽對象為準，否則為真實登入者 */
  const visibilitySubject = previewTarget?.user ?? me;
  const effectiveVisibility = previewTarget?.visibility ?? myVisibility;
  const canMutate = Boolean(me) && !isPreviewMode;
  /** 董事長／管理者／會計：可預覽 KOL 老師入口 */
  const canPreviewKolPortalView = Boolean(me?.role && ["董事長", "管理者", "會計"].includes(me.role)) && !isPreviewMode;
  /** 董事長／會計：代填憑證並直接已匯款（未入帳代墊／可請款待提領） */
  const canRegisterKolAdvanceRemit = Boolean(me?.role && ["董事長", "會計"].includes(me.role)) && canMutate;
  /** 名稱相近的匯出示警：只給財務（會計）和董事長看 */
  const canSeeOutgoingDuplicateAlert = me?.role === "董事長" || me?.role === "會計";
  /** 董事長／會計：可編輯專案額外獎金 */
  const canEditExtraBonus = Boolean(me?.role && ["董事長", "會計"].includes(me.role)) && canMutate;
  /** 董事長／會計：大總表「發票摘要」與展開發票明細（預覽時依對象角色） */
  const canViewMasterInvoiceSummary = Boolean(
    visibilitySubject?.role && ["董事長", "會計"].includes(visibilitySubject.role)
  );

  const loadMasterTaskTemplates = useCallback(async (projectId: string) => {
    const pid = String(projectId ?? "").trim();
    if (!pid) return;
    setMasterTaskTemplatesLoading(true);
    setMasterTaskTemplatesError(null);
    try {
      const res = await fetch(`/api/master/task-templates?projectId=${encodeURIComponent(pid)}`, { cache: "no-store" });
      const data = (await safeResJson(res)) as {
        ok?: boolean;
        error?: string;
        templates?: MasterTaskTemplate[];
      };
      if (!res.ok || !data.ok) {
        setMasterTaskTemplatesError(data.error ?? "讀取排程模板失敗");
        return;
      }
      setMasterTaskTemplates(Array.isArray(data.templates) ? data.templates : []);
    } catch (e) {
      setMasterTaskTemplatesError(e instanceof Error ? e.message : "讀取排程模板失敗");
    } finally {
      setMasterTaskTemplatesLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!selectedMaster?.專案ID || !selectedMaster.長期案) {
      setMasterTaskTemplates([]);
      setMasterTaskTemplateDrafts({});
      setMasterTaskTemplatesError(null);
      return;
    }
    void loadMasterTaskTemplates(selectedMaster.專案ID);
  }, [selectedMaster?.專案ID, selectedMaster?.長期案, loadMasterTaskTemplates]);

  useEffect(() => {
    setExtraBonusOpen(false);
    setExtraBonusDraftRecipient("");
    setExtraBonusDraftAmount("");
    setExtraBonusEditingId(null);
    setExtraBonusError(null);
  }, [selectedMaster?.專案ID]);

  const saveExtraBonus = useCallback(async () => {
    if (!selectedMaster || !canEditExtraBonus) return;
    const pid = String(selectedMaster.專案ID ?? "").trim();
    const recipient = extraBonusDraftRecipient.trim();
    const amount = extraBonusDraftAmount.trim();
    if (!pid) {
      setExtraBonusError("缺少專案ID");
      return;
    }
    if (!recipient) {
      setExtraBonusError("請選擇領取人");
      return;
    }
    if (!amount) {
      setExtraBonusError("請填寫金額");
      return;
    }
    setExtraBonusSaving(true);
    setExtraBonusError(null);
    try {
      const editingId = extraBonusEditingId;
      const res = await fetch("/api/payout/extra-bonus", {
        method: editingId ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          editingId
            ? { id: editingId, 領取人: recipient, 分潤金額: amount }
            : { 專案ID: pid, 領取人: recipient, 分潤金額: amount }
        ),
        cache: "no-store",
      });
      const data = (await safeResJson(res)) as { ok?: boolean; error?: string; payout?: PayoutRow };
      if (!res.ok || !data.ok || !data.payout) {
        const detail = String(data.error ?? "").trim();
        setExtraBonusError(detail || `儲存失敗（HTTP ${res.status}）`);
        return;
      }
      setPayoutList((prev) => {
        if (editingId) {
          return prev.map((r) => (String(r.id ?? "") === editingId ? { ...r, ...data.payout! } : r));
        }
        return [...prev, data.payout!];
      });
      setExtraBonusDraftRecipient("");
      setExtraBonusDraftAmount("");
      setExtraBonusEditingId(null);
    } catch (e) {
      setExtraBonusError(e instanceof Error ? e.message : "儲存失敗");
    } finally {
      setExtraBonusSaving(false);
    }
  }, [
    selectedMaster,
    canEditExtraBonus,
    extraBonusDraftRecipient,
    extraBonusDraftAmount,
    extraBonusEditingId,
  ]);

  const removeExtraBonus = useCallback(
    async (id: string) => {
      if (!canEditExtraBonus) return;
      const rowId = String(id ?? "").trim();
      if (!rowId) return;
      if (!window.confirm("確定刪除此筆額外獎金？")) return;
      setExtraBonusSaving(true);
      setExtraBonusError(null);
      try {
        const res = await fetch("/api/payout/extra-bonus", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: rowId }),
          cache: "no-store",
        });
        const data = (await safeResJson(res)) as { ok?: boolean; error?: string };
        if (!res.ok || !data.ok) {
          setExtraBonusError(data.error ?? "刪除失敗");
          return;
        }
        setPayoutList((prev) => prev.filter((r) => String(r.id ?? "") !== rowId));
        if (extraBonusEditingId === rowId) {
          setExtraBonusDraftRecipient("");
          setExtraBonusDraftAmount("");
          setExtraBonusEditingId(null);
        }
      } catch (e) {
        setExtraBonusError(e instanceof Error ? e.message : "刪除失敗");
      } finally {
        setExtraBonusSaving(false);
      }
    },
    [canEditExtraBonus, extraBonusEditingId]
  );

  useEffect(() => {
    const nextDrafts: Record<number, MasterTaskTemplateDraft> = {};
    for (const tpl of masterTaskTemplates) {
      nextDrafts[tpl.id] = {
        任務名稱: String(tpl.任務名稱 ?? ""),
        負責人: String(tpl.負責人 ?? ""),
        備註: String(tpl.備註 ?? ""),
        每月幾號: String(tpl.每月幾號 ?? 1),
        提前天數: String(tpl.提前天數 ?? 0),
        啟用: Boolean(tpl.啟用),
      };
    }
    setMasterTaskTemplateDrafts(nextDrafts);
  }, [masterTaskTemplates]);

  const createMasterTaskTemplateRow = useCallback(async () => {
    const pid = String(selectedMaster?.專案ID ?? "").trim();
    if (!pid) return;
    setMasterTaskTemplatesSaving(true);
    setMasterTaskTemplatesError(null);
    try {
      const res = await fetch("/api/master/task-templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          專案ID: pid,
          任務名稱: newMasterTaskTemplateForm.任務名稱,
          負責人: newMasterTaskTemplateForm.負責人 || null,
          備註: newMasterTaskTemplateForm.備註 || null,
          每月幾號: Number(newMasterTaskTemplateForm.每月幾號),
          提前天數: Number(newMasterTaskTemplateForm.提前天數),
          啟用: true,
        }),
      });
      const data = (await safeResJson(res)) as { ok?: boolean; error?: string; template?: MasterTaskTemplate };
      if (!res.ok || !data.ok || !data.template) {
        setMasterTaskTemplatesError(data.error ?? "新增排程模板失敗");
        return;
      }
      setMasterTaskTemplates((prev) => [data.template as MasterTaskTemplate, ...prev]);
      setNewMasterTaskTemplateForm({ 任務名稱: "", 負責人: "", 備註: "", 每月幾號: "1", 提前天數: "0" });
      setShowCreateMasterTaskTemplateForm(false);
    } catch (e) {
      setMasterTaskTemplatesError(e instanceof Error ? e.message : "新增排程模板失敗");
    } finally {
      setMasterTaskTemplatesSaving(false);
    }
  }, [newMasterTaskTemplateForm, selectedMaster?.專案ID]);

  const toggleMasterTaskTemplateEnabled = useCallback(async (tpl: MasterTaskTemplate) => {
    setMasterTaskTemplatesError(null);
    try {
      const res = await fetch("/api/master/task-templates", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ id: tpl.id, 啟用: !tpl.啟用 }),
      });
      const data = (await safeResJson(res)) as { ok?: boolean; error?: string; template?: MasterTaskTemplate };
      if (!res.ok || !data.ok || !data.template) {
        setMasterTaskTemplatesError(data.error ?? "更新模板失敗");
        return;
      }
      setMasterTaskTemplates((prev) => prev.map((r) => (r.id === tpl.id ? (data.template as MasterTaskTemplate) : r)));
    } catch (e) {
      setMasterTaskTemplatesError(e instanceof Error ? e.message : "更新模板失敗");
    }
  }, []);

  const deleteMasterTaskTemplateRow = useCallback(async (id: number) => {
    setMasterTaskTemplatesError(null);
    setDeletingMasterTaskTemplateId(id);
    try {
      const res = await fetch("/api/master/task-templates", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ id }),
      });
      const data = (await safeResJson(res)) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setMasterTaskTemplatesError(data.error ?? "刪除模板失敗");
        return;
      }
      setMasterTaskTemplates((prev) => prev.filter((r) => r.id !== id));
      setPendingDeleteMasterTaskTemplate(null);
    } catch (e) {
      setMasterTaskTemplatesError(e instanceof Error ? e.message : "刪除模板失敗");
    } finally {
      setDeletingMasterTaskTemplateId(null);
    }
  }, []);

  const deleteTaskRow = useCallback(async (task: TaskRow) => {
    const id = String(task.任務ID ?? "").trim();
    if (!id) return;
    setDeletingTaskId(id);
    try {
      const res = await fetch("/api/tasks", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ 任務ID: id }),
      });
      const data = (await safeResJson(res)) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setSaveTaskError(data.error ?? "刪除任務失敗");
        return;
      }
      setTasks((prev) => prev.filter((x) => x.任務ID !== id));
      if (selectedTask?.任務ID === id) {
        setSelectedTask(null);
        setSaveTaskError(null);
      }
      setPendingDeleteTask(null);
    } catch (e) {
      setSaveTaskError(e instanceof Error ? e.message : "刪除任務失敗");
    } finally {
      setDeletingTaskId(null);
    }
  }, [selectedTask?.任務ID]);

  const saveMasterTaskTemplateRow = useCallback(async (id: number) => {
    const draft = masterTaskTemplateDrafts[id];
    if (!draft) return;
    setMasterTaskTemplatesSaving(true);
    setMasterTaskTemplatesError(null);
    try {
      const res = await fetch("/api/master/task-templates", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          id,
          任務名稱: draft.任務名稱,
          負責人: draft.負責人 || null,
          備註: draft.備註 || null,
          每月幾號: Number(draft.每月幾號),
          提前天數: Number(draft.提前天數),
          啟用: draft.啟用,
        }),
      });
      const data = (await safeResJson(res)) as { ok?: boolean; error?: string; template?: MasterTaskTemplate };
      if (!res.ok || !data.ok || !data.template) {
        setMasterTaskTemplatesError(data.error ?? "儲存模板失敗");
        return;
      }
      setMasterTaskTemplates((prev) => prev.map((r) => (r.id === id ? (data.template as MasterTaskTemplate) : r)));
      setEditingMasterTaskTemplateId(null);
    } catch (e) {
      setMasterTaskTemplatesError(e instanceof Error ? e.message : "儲存模板失敗");
    } finally {
      setMasterTaskTemplatesSaving(false);
    }
  }, [masterTaskTemplateDrafts]);

  const fetchPartnerFormOptions = useCallback(async () => {
    try {
      const res = await fetch("/api/partners/form-options", { cache: "no-store" });
      const data = (await safeResJson(res)) as {
        ok?: boolean;
        nextPartnerId?: string;
        categories?: { 類別一: string[]; 類別二: string[]; 類別三: string[] };
        users?: { name: string; email: string }[];
      };
      if (res.ok && data.ok && data.nextPartnerId && data.categories && data.users) {
        setPartnerFormOptions({
          nextPartnerId: data.nextPartnerId,
          categories: data.categories,
          users: data.users,
        });
        return data;
      }
    } catch {
      /* ignore */
    }
    return null;
  }, []);

  const fetchPartnerEditLogs = useCallback(async (partnerId: string) => {
    const pid = String(partnerId ?? "").trim();
    if (!pid) {
      setPartnerEditLogs([]);
      return;
    }
    setPartnerEditLogsLoading(true);
    try {
      const res = await fetch(`/api/partners/edit-log?PartnerID=${encodeURIComponent(pid)}`, {
        cache: "no-store",
      });
      const data = (await safeResJson(res)) as { ok?: boolean; logs?: PartnerEditLogItem[] };
      if (res.ok && Array.isArray(data.logs)) setPartnerEditLogs(data.logs);
      else setPartnerEditLogs([]);
    } finally {
      setPartnerEditLogsLoading(false);
    }
  }, []);

  const fetchMasterEditLogs = useCallback(async (projectId: string) => {
    const pid = String(projectId ?? "").trim();
    if (!pid) {
      setMasterEditLogs([]);
      return;
    }
    masterEditLogRequestRef.current = pid;
    setMasterEditLogsLoading(true);
    try {
      const res = await fetch(`/api/master/edit-log?專案ID=${encodeURIComponent(pid)}`, {
        cache: "no-store",
      });
      const data = (await safeResJson(res)) as { ok?: boolean; logs?: MasterEditLogItem[] };
      if (masterEditLogRequestRef.current !== pid) return;
      if (res.ok && Array.isArray(data.logs)) {
        setMasterEditLogs(data.logs);
        setMasterEditLogsLoadedFor(pid);
      } else {
        setMasterEditLogs([]);
        setMasterEditLogsLoadedFor("");
      }
    } finally {
      if (masterEditLogRequestRef.current === pid) setMasterEditLogsLoading(false);
    }
  }, []);

  const handleDeletePartner = useCallback(
    async (pt: PartnerRow) => {
      if (!canMutate) {
        window.alert("預覽模式下為唯讀，無法刪除。");
        return;
      }
      const pid = String(pt.PartnerID ?? "").trim();
      const name = String(pt.合作夥伴名稱 ?? pid).trim() || pid;
      if (!pid) return;
      if (!window.confirm(`確定要封存 KOL「${name}」（${pid}）？列表將不再顯示，資料會保留約一個月，期間可由異動紀錄還原；逾期將永久清除主檔（異動紀錄仍留）。`)) return;
      try {
        const res = await fetch(`/api/partners?PartnerID=${encodeURIComponent(pid)}`, {
          method: "DELETE",
        });
        const data = (await safeResJson(res)) as { ok?: boolean; error?: string };
        if (!res.ok || !data.ok) {
          window.alert(data.error ?? "刪除失敗");
          return;
        }
        setPartners((prev) => prev.filter((p) => p.PartnerID !== pid));
        setPartnerEditLogs([]);
        if (selectedPartnerId === pid) setSelectedPartnerId(null);
      } catch (err) {
        window.alert(err instanceof Error ? err.message : "刪除失敗");
      }
    },
    [selectedPartnerId, canMutate]
  );

  /** 是否顯示儲存／可編輯欄位：任一同登入者可編輯（除 KOL開發者） */
  const openPartnerEdit = useCallback((pt: PartnerRow) => {
    const pid = pt.PartnerID ?? "";
    setEditingPartnerSource(pt);
    setEditPartnerForm({
      PartnerID: pid,
      類別一: String(pt.類別一 ?? ""),
      類別二: String(pt.類別二 ?? ""),
      類別三: String(pt.類別三 ?? ""),
      合作夥伴名稱: String(pt.合作夥伴名稱 ?? ""),
      社群網站: String(pt.社群網站 ?? ""),
      粉絲數: String(pt.粉絲數 ?? ""),
      "頻道｜節目名稱": String(pt["頻道｜節目名稱"] ?? ""),
      "是否有經營 私域群": normalizePartnerBoolean(pt["是否有經營 私域群"]),
      資料夾: String(pt.資料夾 ?? ""),
      KOL開發者: String(pt.KOL開發者 ?? ""),
      經銷約開始日: String(pt.經銷約開始日 ?? ""),
      自來件分潤: String(pt.自來件分潤 ?? ""),
      "SDH開發分件分潤": String(pt["SDH開發分件分潤"] ?? ""),
      經銷約結束日: String(pt.經銷約結束日 ?? ""),
      廣告經銷夥伴: normalizePartnerBoolean(pt.廣告經銷夥伴),
      節目製作夥伴: normalizePartnerBoolean(pt.節目製作夥伴),
      課程製作夥伴: normalizePartnerBoolean(pt.課程製作夥伴),
      Email: String(pt.Email ?? ""),
      分級: String(pt.分級 ?? ""),
      報價: String(pt.報價 ?? ""),
    });
    setPartnerEditError(null);
    setShowEditPartner(true);
  }, []);

  const handlePartnerAvatarUpdated = useCallback(
    (updated: PartnerRow) => {
      const pid = updated.PartnerID;
      if (!pid) return;
      setPartners((prev) => prev.map((p) => (p.PartnerID === pid ? { ...p, ...updated } : p)));
      fetchPartnerEditLogs(pid);
    },
    [fetchPartnerEditLogs]
  );

  const canPartnerAgentSave = useMemo(
    () => Boolean(me && editingPartnerSource && canMutate),
    [me, editingPartnerSource, canMutate]
  );

  /** 非董事長／管理者：除 KOL開發者（及審核欄位）外皆可編輯 */
  const partnerFieldEditable = useCallback(
    (key: string) => {
      if (!canMutate) return false;
      if (canEditVisibility) return true;
      if (!canPartnerAgentSave || !editingPartnerSource) return false;
      if (isPartnerAgentBlockedKey(key)) return false;
      return true;
    },
    [canMutate, canEditVisibility, canPartnerAgentSave, editingPartnerSource]
  );

  /** 目前登入者（或預覽對象）可見的資料區塊（③ 自訂 visibility 優先，否則 ① DB 角色可見區塊，最後 fallback 靜態 config） */
  const visibleSections = useMemo(() => {
    if (!visibilitySubject) return [];
    const defaultSecs = getSectionsForRole(visibilitySubject.role);
    let base: string[];
    if (effectiveVisibility?.tables?.length) {
      /** ③ 自訂：是否顯示「總覽」分頁由 tables 是否含 overview 決定 */
      base = [...effectiveVisibility.tables];
    } else {
      const fromDb = systemConfig?.role_visibility?.[visibilitySubject.role]?.sections;
      base = fromDb && fromDb.length > 0 ? [...fromDb] : [...defaultSecs];
      /** ① 不再勾選總覽區塊，儲存時仍會帶入 overview；舊 DB 若無則補上 */
      if (!base.includes("overview")) base = ["overview", ...base];
    }
    /** 舊設定「發票」獨立區塊 → 整併為「財務」 */
    const merged = base.map((s) => (s === "invoices" ? "finance" : s));
    /** 班表／製作控管：舊自訂可見範圍若沒勾，讀取時仍補上（員工角色） */
    return ensureProductionSection(
      visibilitySubject.role,
      ensureScheduleSection(visibilitySubject.role, ensureMasterSectionForRole(visibilitySubject.role, [...new Set(merged)]))
    );
  }, [visibilitySubject, effectiveVisibility, systemConfig]);

  /** Dashboard 分頁列表：一般使用者只有資料區塊；董事長/管理者多「可見性與權限」「帳號視角」；董事長另有「異動紀錄」 */
  const isChairman = visibilitySubject?.role === "董事長";
  const realIsChairman = me?.role === "董事長";
  const showAuditTab = realIsChairman && !isPreviewMode;
  const tabSections = useMemo(() => {
    if (!me) return [];
    if (!visibleSections.length) {
      const adminOnly: string[] = [];
      if (canEditVisibility) {
        adminOnly.push("visibility", "user_perspectives");
      }
      if (showAuditTab) adminOnly.push("audit");
      return adminOnly;
    }
    const prefix: string[] = [];
    if (canEditVisibility) {
      prefix.push("visibility", "user_perspectives");
    }
    if (showAuditTab) prefix.push("audit");
    const base = prefix.length ? ([...prefix, ...visibleSections] as string[]) : visibleSections;
    if (!tabOrder || tabOrder.length === 0) return base;
    // 依照 tabOrder 排序，過濾掉已不存在的 key，並補上新增的 key
    const setBase = new Set(base);
    const ordered = tabOrder.filter((k) => setBase.has(k));
    const rest = base.filter((k) => !ordered.includes(k));
    let merged = [...ordered, ...rest];
    merged = merged.filter((k) => k !== "invoices");
    /** 總覽固定緊接在管理分頁之後（或置於資料分頁最前） */
    if (merged.includes("overview")) {
      const without = merged.filter((k) => k !== "overview");
      const insertAfter = without.includes("user_perspectives")
        ? "user_perspectives"
        : without.includes("visibility")
          ? "visibility"
          : without.includes("audit")
            ? "audit"
            : null;
      if (insertAfter) {
        const idx = without.indexOf(insertAfter);
        return [...without.slice(0, idx + 1), "overview", ...without.slice(idx + 1)];
      }
      return ["overview", ...without];
    }
    return merged;
  }, [me, visibleSections, canEditVisibility, tabOrder, showAuditTab]);

  /** 目前選取的區塊（分頁）：預設為 visibleSections 第 1 個 */
  const [activeSection, setActiveSection] = useState<string | null>(null);

  useEffect(() => {
    if (!me) {
      setActiveSection(null);
      return;
    }
    setActiveSection((prev) => {
      // 管理者專屬分頁不在 visibleSections 中，需額外允許
      if (canEditVisibility && prev === "visibility") return "visibility";
      if (canEditVisibility && prev === "user_perspectives") return "user_perspectives";
      if (showAuditTab && prev === "audit") return "audit";
      if (prev === "invoices") return "finance";
      return prev && visibleSections.includes(prev)
        ? prev
        : visibleSections[0] ?? (canEditVisibility ? "visibility" : showAuditTab ? "audit" : null);
    });
  }, [me, visibleSections, canEditVisibility, showAuditTab]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const raw = localStorage.getItem(OVERVIEW_SCOPE_STORAGE_KEY);
      if (raw === "company" || raw === "mine") setOverviewScopeState(raw);
    } catch {
      /* ignore */
    }
  }, []);

  const setOverviewScope = useCallback((s: "mine" | "company") => {
    setOverviewScopeState(s);
    try {
      localStorage.setItem(OVERVIEW_SCOPE_STORAGE_KEY, s);
    } catch {
      /* ignore */
    }
  }, []);

  /** 取得某 Table 的可見欄位 key 列表（③ 使用者可見範圍） */
  const getVisibleColumnKeys = useCallback(
    (tableKey: string): string[] => {
      if (tableKey === "overview") {
        const cols = effectiveVisibility?.columns?.overview;
        const allKeys = (TABLE_COLUMNS.overview ?? []).map((c) => c.key);
        if (!cols || cols.length === 0) return allKeys;
        if (cols.includes("*")) return allKeys;
        return cols.filter((k) => allKeys.includes(k));
      }
      const cols = effectiveVisibility?.columns?.[tableKey];
      let normalized: string[] | undefined =
        tableKey === "tasks" && cols && !cols.includes("*")
          ? cols.map((c) => (c === "狀態" ? "任務類型" : c))
          : cols;
      if (tableKey === "finance" && Array.isArray(normalized) && !normalized.includes("*")) {
        const legacy: Record<string, string> = {
          員工分潤狀態: "員工分潤日期",
        };
        normalized = [...new Set(normalized.map((k) => legacy[k] ?? k))];
      }
      const allKeys = (TABLE_COLUMNS[tableKey] ?? []).map((c) => c.key);
      if (!normalized || normalized.includes("*")) {
        if (tableKey === "master") return allKeys.filter((k) => k !== "款項進度");
        return allKeys;
      }
      /** 任務表：系統時間欄位併入可見清單（舊 ③ 設定未勾選時仍顯示） */
      if (tableKey === "tasks") {
        const merged = [...normalized];
        for (const sys of ["建立者", "開始時間", "完成時間"] as const) {
          if (allKeys.includes(sys) && !merged.includes(sys)) merged.push(sys);
        }
        return merged.filter((k) => allKeys.includes(k));
      }
      /** 財務：新欄「專案名稱」緊接在 專案ID 後（舊 ③ 設定未勾選時仍顯示） */
      if (tableKey === "finance") {
        const merged = [...normalized];
        if (allKeys.includes("專案名稱") && !merged.includes("專案名稱")) {
          const idx = merged.indexOf("專案ID");
          if (idx !== -1) merged.splice(idx + 1, 0, "專案名稱");
          else merged.unshift("專案名稱");
        }
        return merged.filter((k) => allKeys.includes(k));
      }
      /** 發票清冊：光貿狀態緊接發票號碼後（舊 ③ 設定未勾選時仍顯示） */
      if (tableKey === "invoices") {
        const merged = [...normalized];
        if (allKeys.includes("光貿上傳狀態") && !merged.includes("光貿上傳狀態")) {
          const idx = merged.indexOf("發票號碼");
          if (idx !== -1) merged.splice(idx + 1, 0, "光貿上傳狀態");
          else merged.push("光貿上傳狀態");
        }
        return merged.filter((k) => allKeys.includes(k));
      }
      /** 大總表：主表不顯示款項進度；發票摘要僅董事長／會計 */
      if (tableKey === "master") {
        const merged = [...normalized];
        if (merged.includes("專案引薦人") && !merged.includes("專案開發人") && allKeys.includes("專案開發人")) {
          const idx = merged.indexOf("專案引薦人");
          merged.splice(idx + 1, 0, "專案開發人");
        }
        const canSeeInvoiceSummary = Boolean(
          visibilitySubject?.role && ["董事長", "會計"].includes(visibilitySubject.role)
        );
        if (canSeeInvoiceSummary && allKeys.includes("發票摘要") && !merged.includes("發票摘要")) {
          const idx = merged.indexOf("專案狀態");
          if (idx !== -1) merged.splice(idx + 1, 0, "發票摘要");
          else merged.push("發票摘要");
        }
        return merged.filter(
          (k) =>
            allKeys.includes(k) &&
            k !== "款項進度" &&
            (canSeeInvoiceSummary || k !== "發票摘要")
        );
      }
      return normalized;
    },
    [effectiveVisibility, visibilitySubject?.role]
  );

  /** 文字搜尋：在指定欄位中做簡單子字串比對（大小寫不分） */
  const filterRowsBySearch = useCallback(
    <T extends Record<string, unknown>>(rows: T[], keys: string[], keyword: string): T[] => {
      const q = keyword.trim().toLowerCase();
      if (!q || !keys.length) return rows;
      return rows.filter((row) =>
        keys.some((k) => String((row as unknown as Record<string, unknown>)[k] ?? "").toLowerCase().includes(q))
      );
    },
    []
  );

  /** 合作夥伴「合作夥伴名稱」→ 列（大總表模式 B：主管／KOL開發者依 KOL 名稱對應；經紀人為專案欄位） */
  const partnerByKolName = useMemo(() => {
    const m = new Map<string, PartnerRow>();
    for (const p of partners) {
      const name = String(p.合作夥伴名稱 ?? "").trim();
      if (name) m.set(name, p);
    }
    return m;
  }, [partners]);
  const createMasterSelectedPartner = useMemo(
    () => partnerByKolName.get(String(createForm.KOL名稱 ?? "").trim()),
    [partnerByKolName, createForm.KOL名稱]
  );
  const selectedMasterPartner = useMemo(() => {
    const kolName = isEditingMaster ? editMasterForm.KOL名稱 : selectedMaster?.KOL名稱;
    return partnerByKolName.get(String(kolName ?? "").trim());
  }, [partnerByKolName, isEditingMaster, editMasterForm.KOL名稱, selectedMaster?.KOL名稱]);

  /** 列過濾：依 ② 資料可見規則，非 fullAccess 時只顯示 match_fields 符合登入者（或預覽對象）姓名/Email 的列；空字串視同未勾選 */
  const filterRowsByVisibility = useCallback(
    <T extends Record<string, unknown>>(rows: T[], tableKey: string): T[] => {
      if (!visibilitySubject || isFullAccessRole(visibilitySubject.role)) return rows;
      const raw = visibilityRules[tableKey] ?? [];
      const matchFields = (Array.isArray(raw) ? raw : []).map((f) => String(f).trim()).filter(Boolean);
      const fields =
        tableKey === "master" ? [...new Set([...matchFields, "執行管理員", "直屬主管"])] : matchFields;
      if (fields.length === 0) return rows;
      const uName = (visibilitySubject.name ?? "").trim();
      const uEmail = (visibilitySubject.email ?? "").trim();
      return rows.filter((row) => {
        for (const key of fields) {
          let val = String((row as unknown as Record<string, unknown>)[key] ?? "").trim();
          if (!val && tableKey === "master" && key === "KOL開發者") {
            const r = row as unknown as MasterRow;
            const p = partnerByKolName.get(String(r.KOL名稱 ?? "").trim());
            val = String((p as Record<string, unknown> | undefined)?.[key] ?? "").trim();
          }
          if (!val) continue;
          if (val === uName || val === uEmail) return true;
        }
        return false;
      });
    },
    [visibilitySubject, visibilityRules, partnerByKolName]
  );

  const masterListByCreatedAt = useMemo(
    () => sortMasterRowsByCreatedAt(masterList, masterCreatedSortDirection),
    [masterList, masterCreatedSortDirection]
  );

  /** ② 任務表列級可見性（與下方 filteredTasks 同源，僅計算一次） */
  const visibilityFilteredTasks = useMemo(
    () => filterRowsByVisibility(tasks as unknown as Record<string, unknown>[], "tasks") as unknown as TaskRow[],
    [tasks, filterRowsByVisibility]
  );

  /**
   * 任務負責人為登入者之任務所屬專案 ID：擴充大總表整列（整專案）。
   * 改為掃描**全部載入任務**（不依 ②），與「指派給誰誰就該對到專案」一致；
   * 任務清單本身仍只顯示 ② 可見列，兩者脫鉤。全權角色不擴充。
   */
  const taskVisibleProjectIdsForMasterAugment = useMemo(() => {
    if (!visibilitySubject || isFullAccessRole(visibilitySubject.role)) return null;
    const uName = (visibilitySubject.name ?? "").trim();
    const uEmail = (visibilitySubject.email ?? "").trim();
    const s = new Set<string>();
    for (const t of tasks) {
      if (!taskAssigneeIsUser(t, uName, uEmail)) continue;
      const pid = String(t.專案ID ?? "").trim();
      if (pid) s.add(pid);
    }
    return s;
  }, [visibilitySubject, tasks]);

  const filteredMasterList = useMemo(() => {
    const base = filterRowsByVisibility(
      masterListByCreatedAt as unknown as Record<string, unknown>[],
      "master"
    ) as unknown as MasterRow[];
    if (!taskVisibleProjectIdsForMasterAugment || taskVisibleProjectIdsForMasterAugment.size === 0) {
      return base;
    }
    const allowedPid = new Set<string>();
    for (const r of base) {
      const pid = String(r.專案ID ?? "").trim();
      if (pid) allowedPid.add(pid);
    }
    for (const pid of taskVisibleProjectIdsForMasterAugment) {
      allowedPid.add(pid);
    }
    const baseRef = new Set(base);
    return masterListByCreatedAt.filter((r) => {
      const pid = String(r.專案ID ?? "").trim();
      if (pid && allowedPid.has(pid)) return true;
      return baseRef.has(r);
    }) as MasterRow[];
  }, [masterListByCreatedAt, filterRowsByVisibility, taskVisibleProjectIdsForMasterAugment]);

  /** 可見範圍內專案ID → 列（供母／子案生命週期跟母案） */
  const masterByProjectIdForLifecycle = useMemo(() => {
    const m = new Map<string, MasterRow>();
    for (const row of filteredMasterList) {
      const id = String(row.專案ID ?? "").trim();
      if (id) m.set(id, row);
    }
    return m;
  }, [filteredMasterList]);

  /** 大總表頂部「進行中／已結案」數量（② 可見範圍內；子案跟母案歸屬） */
  const masterLifecycleCounts = useMemo(() => {
    let active = 0;
    let closed = 0;
    for (const row of filteredMasterList) {
      if (effectiveMasterInProgress(row, masterByProjectIdForLifecycle)) {
        active += 1;
      } else {
        closed += 1;
      }
    }
    return { active, closed };
  }, [filteredMasterList, masterByProjectIdForLifecycle]);

  /** 大總表：先依「進行中／已結案」篩選（子案生命週期跟母案） */
  const masterLifecycleBaseList = useMemo(() => {
    if (masterLifecycleTab === "in_progress") {
      return filteredMasterList.filter((row) =>
        effectiveMasterInProgress(row, masterByProjectIdForLifecycle)
      );
    }
    return filteredMasterList.filter(
      (row) => !effectiveMasterInProgress(row, masterByProjectIdForLifecycle)
    );
  }, [filteredMasterList, masterLifecycleTab, masterByProjectIdForLifecycle]);

  /** 大總表：生命週期內再依「全部／僅長期案」篩選 */
  const masterLongTermFilteredList = useMemo(() => {
    if (masterLongTermFilter === "all") return masterLifecycleBaseList;
    return masterLifecycleBaseList.filter((row) => Boolean(row.長期案));
  }, [masterLifecycleBaseList, masterLongTermFilter]);

  const masterLongTermCounts = useMemo(() => {
    const all = masterLifecycleBaseList.length;
    const longTermOnly = masterLifecycleBaseList.filter((row) => Boolean(row.長期案)).length;
    return { all, longTermOnly };
  }, [masterLifecycleBaseList]);

  /** 大總表：再依子分頁「專案類型」篩選後的列表（再套用關鍵字搜尋） */
  const masterTabFilteredList = useMemo(() => {
    if (masterSubTab === "全部") return masterLongTermFilteredList;
    return masterLongTermFilteredList.filter((row) => String(row.專案類型 ?? "").trim() === masterSubTab);
  }, [masterLongTermFilteredList, masterSubTab]);

  /** 合作夥伴 / KOL：與其他表相同，依 ② match_fields 篩列（未勾選 = 不篩；勾選欄位 = 該欄等於登入者姓名或帳號） */
  const filteredPartners = useMemo(
    () => filterRowsByVisibility(partners as unknown as Record<string, unknown>[], "partners") as unknown as PartnerRow[],
    [partners, filterRowsByVisibility]
  );
  const filteredTasks = visibilityFilteredTasks;
  /** 董事長／管理者：任務「依員工」彙總視圖 */
  const canManageTaskWorkloadView = useMemo(
    () => Boolean(me && ["董事長", "管理者"].includes(me.role)),
    [me]
  );
  /** 「指派給我」：所有員工皆可，依任務負責人是否為目前視角（含預覽） */
  const tasksForSection = useMemo(() => {
    if (tasksAssigneeScope !== "mine") return filteredTasks;
    const subject = visibilitySubject ?? me;
    if (!subject) return filteredTasks;
    const uName = (subject.name ?? "").trim();
    const uEmail = (subject.email ?? "").trim();
    return filteredTasks.filter((t) => taskAssigneeIsUser(t, uName, uEmail));
  }, [filteredTasks, tasksAssigneeScope, visibilitySubject, me]);
  const tasksLifecycleCounts = useMemo(() => {
    let inProgress = 0;
    let completed = 0;
    for (const t of tasksForSection) {
      if (t.任務完成) completed += 1;
      else inProgress += 1;
    }
    return { inProgress, completed };
  }, [tasksForSection]);
  const tasksLifecycleFilteredList = useMemo(
    () =>
      tasksForSection.filter((t) =>
        tasksLifecycleTab === "completed" ? Boolean(t.任務完成) : !Boolean(t.任務完成)
      ),
    [tasksForSection, tasksLifecycleTab]
  );

  const overviewDirectorCompanyView = Boolean(visibilitySubject?.role === "董事長" && overviewScope === "company");

  const overviewMyTaskProjectIds = useMemo(() => {
    if (!visibilitySubject) return new Set<string>();
    const uName = (visibilitySubject.name ?? "").trim();
    const uEmail = (visibilitySubject.email ?? "").trim();
    const next = new Set<string>();
    for (const t of filteredTasks) {
      if (!taskAssigneeIsUser(t, uName, uEmail)) continue;
      const pid = String(t.專案ID ?? "").trim();
      if (pid) next.add(pid);
    }
    return next;
  }, [filteredTasks, visibilitySubject]);

  const overviewProjectRows = useMemo(() => {
    if (!visibilitySubject) return [];
    const uName = (visibilitySubject.name ?? "").trim();
    const uEmail = (visibilitySubject.email ?? "").trim();
    const inProgress = filteredMasterList.filter((row) => isProjectInProgress(row.專案狀態));
    if (overviewDirectorCompanyView) return inProgress.slice(0, 100);
    return inProgress
      .filter((row) => isMasterRowRelatedToUser(row, uName, uEmail, overviewMyTaskProjectIds, partnerByKolName))
      .slice(0, 100);
  }, [filteredMasterList, visibilitySubject, overviewDirectorCompanyView, overviewMyTaskProjectIds, partnerByKolName]);

  const overviewTaskRows = useMemo(() => {
    if (!visibilitySubject) return [];
    const uName = (visibilitySubject.name ?? "").trim();
    const uEmail = (visibilitySubject.email ?? "").trim();
    const open = filteredTasks.filter((t) => !t.任務完成);
    if (overviewDirectorCompanyView) return open.slice(0, 150);
    return open.filter((t) => taskAssigneeIsUser(t, uName, uEmail)).slice(0, 150);
  }, [filteredTasks, visibilitySubject, overviewDirectorCompanyView]);

  /** 總覽頂部指標：③ columns.overview 優先；舊版 overview_kpis；最後依 system_config／靜態角色預設 */
  const visibleOverviewKpiKeys = useMemo((): OverviewKpiKey[] => {
    if (!visibilitySubject) return [];
    const fromRole =
      systemConfig?.overview_kpi_by_role?.[visibilitySubject.role] ??
      getDefaultOverviewKpisForRole(visibilitySubject.role);
    const colKeys = effectiveVisibility?.columns?.overview;
    if (colKeys && colKeys.length > 0) {
      if (colKeys.includes("*")) return [...OVERVIEW_KPI_KEYS] as OverviewKpiKey[];
      const filtered = colKeys.filter((k): k is OverviewKpiKey =>
        OVERVIEW_KPI_KEYS.includes(k as OverviewKpiKey)
      );
      return (filtered.length ? filtered : (fromRole as OverviewKpiKey[])) as OverviewKpiKey[];
    }
    const legacy = effectiveVisibility?.overview_kpis;
    if (legacy !== null && legacy !== undefined && legacy.length > 0) {
      return legacy.filter((k): k is OverviewKpiKey => OVERVIEW_KPI_KEYS.includes(k as OverviewKpiKey));
    }
    if (legacy !== null && legacy !== undefined && legacy.length === 0) return [];
    const fromR = fromRole.filter((k) => OVERVIEW_KPI_KEYS.includes(k as OverviewKpiKey));
    return (fromR.length ? fromR : [...OVERVIEW_KPI_KEYS]) as OverviewKpiKey[];
  }, [
    visibilitySubject,
    systemConfig?.overview_kpi_by_role,
    effectiveVisibility?.columns?.overview,
    effectiveVisibility?.overview_kpis,
  ]);

  const masterRowsForOverviewKpis = useMemo(() => {
    if (!visibilitySubject) return [];
    const uName = (visibilitySubject.name ?? "").trim();
    const uEmail = (visibilitySubject.email ?? "").trim();
    if (overviewDirectorCompanyView) return filteredMasterList;
    return filteredMasterList.filter((row) =>
      isMasterRowRelatedToUser(row, uName, uEmail, overviewMyTaskProjectIds, partnerByKolName)
    );
  }, [filteredMasterList, visibilitySubject, overviewDirectorCompanyView, overviewMyTaskProjectIds, partnerByKolName]);

  const overviewKpiMetrics = useMemo(() => {
    if (!visibilitySubject) return null;
    const uName = (visibilitySubject.name ?? "").trim();
    const uEmail = (visibilitySubject.email ?? "").trim();
    const inProgress = (rows: MasterRow[]) => rows.filter((row) => isProjectInProgress(row.專案狀態));
    const projectCount = overviewDirectorCompanyView
      ? inProgress(filteredMasterList).length
      : inProgress(filteredMasterList).filter((row) =>
          isMasterRowRelatedToUser(row, uName, uEmail, overviewMyTaskProjectIds, partnerByKolName)
        ).length;
    const pendingTasks = filteredTasks.filter(
      (t) => !t.任務完成 && taskAssigneeIsUser(t, uName, uEmail)
    ).length;
    let totalUntaxedAmount = 0;
    let totalCost = 0;
    const overviewProjectIds = new Set<string>();
    for (const row of masterRowsForOverviewKpis) {
      totalUntaxedAmount += masterRowUntaxedTotal(row);
      totalCost += masterRowCostSum(row);
      const pid = String(row.專案ID ?? "").trim();
      if (pid) overviewProjectIds.add(pid);
    }
    for (const row of dedupePayoutRows(payoutList)) {
      const pid = String(row.專案ID ?? "").trim();
      if (!pid || !overviewProjectIds.has(pid)) continue;
      totalCost += parseNumericField(row.分潤金額);
    }
    const grossMarginPct = totalUntaxedAmount > 0 ? ((totalUntaxedAmount - totalCost) / totalUntaxedAmount) * 100 : null;
    return { projectCount, pendingTasks, totalRevenue: totalUntaxedAmount, totalCost, grossMarginPct };
  }, [visibilitySubject, filteredMasterList, filteredTasks, overviewDirectorCompanyView, overviewMyTaskProjectIds, masterRowsForOverviewKpis, partnerByKolName, payoutList]);

  const masterVisibleCols = useMemo(() => getVisibleColumnKeys("master"), [getVisibleColumnKeys]);
  const partnersVisibleCols = useMemo(() => getVisibleColumnKeys("partners"), [getVisibleColumnKeys]);
  const tasksVisibleCols = useMemo(() => getVisibleColumnKeys("tasks"), [getVisibleColumnKeys]);
  const filteredPayout = useMemo(
    () => filterRowsByVisibility(payoutList as unknown as Record<string, unknown>[], "payout") as unknown as PayoutRow[],
    [payoutList, filterRowsByVisibility]
  );
  const payoutVisibleCols = useMemo(
    () => normalizePayoutVisibleKeys(getVisibleColumnKeys("payout")),
    [getVisibleColumnKeys]
  );
  /** 分潤表實際欄順序：與權限／可見欄位一致，但全角色統一為「分潤金額優先」 */
  const payoutColsForDisplay = useMemo(() => sortPayoutColumnsForDisplay(payoutVisibleCols), [payoutVisibleCols]);
  /** 待結帳／待分潤不顯示匯款日期。已分潤一定顯示標記當天的日期。 */
  const payoutColsForActiveWorkflowTab = useMemo(() => {
    const withoutRemit = payoutColsForDisplay.filter((k) => k !== "分潤匯款日期");
    if (payoutWorkflowTab !== "settled") return withoutRemit;
    const next = [...withoutRemit];
    const nameAt = next.indexOf("專案名稱");
    next.splice(nameAt >= 0 ? nameAt + 1 : next.length, 0, "分潤匯款日期");
    return next;
  }, [payoutColsForDisplay, payoutWorkflowTab]);
  const financeVisibleCols = useMemo(() => getVisibleColumnKeys("finance"), [getVisibleColumnKeys]);
  const invoicesVisibleCols = useMemo(() => getVisibleColumnKeys("invoices"), [getVisibleColumnKeys]);
  const paymentRecordsVisibleCols = useMemo(() => getVisibleColumnKeys("paymentRecords"), [getVisibleColumnKeys]);
  const invoiceLedgerTabs = useMemo(
    () => [
      { key: "all" as const, label: "全部", count: invoices.length },
      {
        key: "uncredited" as const,
        label: "未入帳",
        count: invoices.filter((r) => !invoiceIsCreditedForLedger(r, invoiceLedgerSnapshot)).length,
      },
      {
        key: "credited" as const,
        label: "已入帳",
        count: invoices.filter((r) => invoiceIsCreditedForLedger(r, invoiceLedgerSnapshot)).length,
      },
    ],
    [invoices, invoiceLedgerSnapshot]
  );
  const invoiceMonthTabs = useMemo(() => {
    const base = filterInvoicesByLedgerTab(invoices, invoiceLedgerTab, invoiceLedgerSnapshot);
    const counts = new Map<string, number>();
    for (const inv of base) {
      const key = invoiceMonthKeyForLedgerTab(inv, invoiceLedgerTab, invoiceLedgerSnapshot);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const months = [...counts.keys()].sort((a, b) => {
      if (a === "未分類") return 1;
      if (b === "未分類") return -1;
      return b.localeCompare(a);
    });
    return [
      { key: "all", label: "全部月份", count: base.length },
      ...months.map((key) => ({ key, label: invoiceMonthLabel(key), count: counts.get(key) ?? 0 })),
    ];
  }, [invoices, invoiceLedgerTab, invoiceLedgerSnapshot]);
  const monthFilteredInvoices = useMemo(() => {
    let rows = filterInvoicesByLedgerTab(invoices, invoiceLedgerTab, invoiceLedgerSnapshot);
    if (invoiceMonthTab !== "all") {
      rows = rows.filter(
        (inv) =>
          invoiceMonthKeyForLedgerTab(inv, invoiceLedgerTab, invoiceLedgerSnapshot) === invoiceMonthTab
      );
    }
    return rows;
  }, [invoices, invoiceLedgerTab, invoiceMonthTab, invoiceLedgerSnapshot]);
  const selectedInvoiceIdSet = useMemo(() => new Set(selectedInvoiceIds), [selectedInvoiceIds]);
  const invoiceDirtyIdSet = useMemo(() => new Set(invoiceDirtyIds), [invoiceDirtyIds]);
  /** 發票清冊：已勾選且有未存檔變更（批次存檔用） */
  const selectedDirtyInvoiceIds = useMemo(
    () => selectedInvoiceIds.filter((id) => id.trim() !== "" && invoiceDirtyIdSet.has(id)),
    [selectedInvoiceIds, invoiceDirtyIdSet]
  );
  /** 發票清冊：勾選列的發票金額含稅即時加總（狀態列用） */
  const selectedInvoicesTaxedAmountSum = useMemo(() => {
    let sum = 0;
    for (const inv of invoices) {
      const id = inv.id;
      if (typeof id !== "string" || !id.trim()) continue;
      if (!selectedInvoiceIdSet.has(id)) continue;
      sum += parseNumericField(inv.發票金額含稅);
    }
    return sum;
  }, [invoices, selectedInvoiceIdSet]);
  const deletingInvoiceIdSet = useMemo(() => new Set(deletingInvoiceIds), [deletingInvoiceIds]);
  const deletingPaymentIdSet = useMemo(() => new Set(deletingPaymentIds), [deletingPaymentIds]);
  const paymentDirtyIdSet = useMemo(() => new Set(paymentDirtyIds), [paymentDirtyIds]);

  const financeByProjectId = useMemo(() => {
    const m = new Map<string, FinanceRow>();
    for (const f of finance) {
      const pid = String(f.專案ID ?? "").trim();
      if (pid) m.set(pid, f);
    }
    return m;
  }, [finance]);


  const invoiceSummaryByProjectId = useMemo(() => {
    const grouped = new Map<string, InvoiceRow[]>();
    for (const invoice of invoices) {
      const pid = String(invoice.專案ID ?? "").trim();
      if (!pid) continue;
      const rows = grouped.get(pid) ?? [];
      rows.push(invoice);
      grouped.set(pid, rows);
    }
    const summaries = new Map<string, InvoiceSummary>();
    for (const [pid, rows] of grouped) {
      summaries.set(pid, buildInvoiceSummary(rows));
    }
    return summaries;
  }, [invoices]);

  const masterByProjectId = useMemo(() => {
    const m = new Map<string, MasterRow>();
    for (const row of masterList) {
      const pid = String(row.專案ID ?? "").trim();
      if (pid) m.set(pid, row);
    }
    return m;
  }, [masterList]);

  useEffect(() => {
    masterEditLogRequestRef.current = "";
    setMasterEditLogsOpen(false);
    setMasterEditLogs([]);
    setMasterEditLogsLoadedFor("");
    setMasterEditLogsLoading(false);
  }, [selectedMaster?.專案ID]);

  const toggleMasterEditLogs = useCallback(() => {
    const pid = String(selectedMaster?.專案ID ?? "").trim();
    if (masterEditLogsOpen) {
      setMasterEditLogsOpen(false);
      return;
    }
    setMasterEditLogsOpen(true);
    if (!pid || masterEditLogsLoadedFor === pid) return;
    void fetchMasterEditLogs(pid);
  }, [selectedMaster?.專案ID, masterEditLogsOpen, masterEditLogsLoadedFor, fetchMasterEditLogs]);

  const openProjectDetailById = useCallback(
    (projectId: string) => {
      const master = masterByProjectId.get(projectId.trim());
      if (!master) return;
      setActiveSection("master");
      setSelectedMaster(master);
      setIsEditingMaster(false);
      setSaveMasterError(null);
      setShowDeleteMasterConfirm(false);
      setPendingDeleteMasterTaskTemplate(null);
      setMasterDetailPane("project");
      window.setTimeout(() => {
        document.getElementById("master-detail-dock")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }, 80);
    },
    [masterByProjectId]
  );

  /** 離開大總表就關掉專案詳情，避免跑去別的分頁變成浮窗 */
  useEffect(() => {
    if (activeSection === "master") return;
    setSelectedMaster(null);
    setIsEditingMaster(false);
    setSaveMasterError(null);
    setShowDeleteMasterConfirm(false);
    setPendingDeleteMasterTaskTemplate(null);
    setMasterDetailPane("project");
  }, [activeSection]);

  const createSimilarMatches = useMemo(
    () =>
      findSimilarProjectNames(masterList, {
        專案名稱: createForm.專案名稱,
        KOL名稱: createForm.KOL名稱,
      }),
    [masterList, createForm.專案名稱, createForm.KOL名稱]
  );
  const createSimilarKey = `${String(createForm.專案名稱 ?? "").trim()}||${String(createForm.KOL名稱 ?? "").trim()}`;
  const createSimilarAck = createSimilarMatches.length > 0 && createSimilarAckKey === createSimilarKey;

  const editSimilarMatches = useMemo(() => {
    if (!isEditingMaster || !selectedMaster) return [];
    const nameChanged = String(editMasterForm.專案名稱 ?? "").trim() !== String(selectedMaster.專案名稱 ?? "").trim();
    const kolChanged = String(editMasterForm.KOL名稱 ?? "").trim() !== String(selectedMaster.KOL名稱 ?? "").trim();
    if (!nameChanged && !kolChanged) return [];
    return findSimilarProjectNames(masterList, {
      專案名稱: editMasterForm.專案名稱,
      KOL名稱: editMasterForm.KOL名稱,
      excludeId: selectedMaster.專案ID,
    });
  }, [isEditingMaster, selectedMaster, masterList, editMasterForm.專案名稱, editMasterForm.KOL名稱]);
  const editSimilarKey = `${String(editMasterForm.專案名稱 ?? "").trim()}||${String(editMasterForm.KOL名稱 ?? "").trim()}||${String(selectedMaster?.專案ID ?? "")}`;
  const editSimilarAck = editSimilarMatches.length > 0 && editSimilarAckKey === editSimilarKey;

  const closeCreateMasterModal = useCallback(() => {
    setShowCreateMaster(false);
    setCreating(false);
    setCreateError(null);
    setCreateMasterCopyFromLabel(null);
    setCreateSimilarAckKey("");
  }, []);

  const openCreateMasterBlank = useCallback(() => {
    const meRow = users.find((user) => user.email === me?.email);
    const pmName = String(me?.name ?? meRow?.name ?? "").trim();
    setCreateForm(
      stampNewProjectPm(
        emptyMasterCreateForm(
          payoutDefaults as unknown as Record<string, string>,
          masterSubTab !== "全部" ? masterSubTab : ""
        ),
        pmName,
        String(meRow?.直屬主管 ?? me?.直屬主管 ?? "").trim(),
        isCompanySupervisor(
          pmName,
          users.map((user) => user.直屬主管 ?? "")
        )
      )
    );
    setCreateMasterCopyFromLabel(null);
    setCreateError(null);
    setCreateSimilarAckKey("");
    setShowCreateMaster(true);
  }, [payoutDefaults, masterSubTab, me, users]);

  /** 複製專案 → 關閉原詳情並開啟新增草稿（金額空白；不連動任務／財務） */
  const openCreateMasterFromCopy = useCallback(
    (source: MasterRow) => {
      if (!canMutate) return;
      const meRow = users.find((user) => user.email === me?.email);
      const pmName = String(me?.name ?? meRow?.name ?? "").trim();
      setCreateForm(
        stampNewProjectPm(
          buildMasterCreateFormFromCopy(source, payoutDefaults as unknown as Record<string, string>),
          pmName,
          String(meRow?.直屬主管 ?? me?.直屬主管 ?? "").trim(),
          isCompanySupervisor(
            pmName,
            users.map((user) => user.直屬主管 ?? "")
          )
        )
      );
      const srcName = String(source.專案名稱 ?? "").trim() || "—";
      const srcId = String(source.專案ID ?? "").trim() || "—";
      setCreateMasterCopyFromLabel(`${srcName}（${srcId}）`);
      setCreateSimilarAckKey("");
      setCreateError(null);
      setSelectedMaster(null);
      setIsEditingMaster(false);
      setSaveMasterError(null);
      setShowDeleteMasterConfirm(false);
      setPendingDeleteMasterTaskTemplate(null);
      setShowCreateMaster(true);
    },
    [canMutate, payoutDefaults, me, users]
  );

  /**
   * KOL 區塊主列表欄位（③ 可見欄位交集；主從式 UI 改由 PartnersMasterDetail 呈現）
   */
  const partnerSearchCols = useMemo(
    () =>
      [
        "PartnerID",
        "合作夥伴名稱",
        "Email",
        "類別一",
        "類別二",
        "類別三",
        "分級",
        "粉絲數",
        "頻道｜節目名稱",
        "資料夾",
        "KOL開發者",
      ].filter((k) => partnersVisibleCols.includes(k) || ["PartnerID", "Email", "類別一", "類別二", "類別三", "分級"].includes(k)),
    [partnersVisibleCols]
  );

  /** 套用關鍵字搜尋後的各 Table 資料（大總表：先進行中/已結案 → 專案類型 → 搜尋；模式 B 欄由合作夥伴帶出） */
  const searchedMasterHits = useMemo(() => {
    const q = deferredMasterSearch.trim().toLowerCase();
    if (!q) return masterTabFilteredList;
    return masterTabFilteredList.filter((row) => {
      if (
        masterVisibleCols.some((k) =>
          masterTableCellText(row, k, partnerByKolName, financeByProjectId, invoiceSummaryByProjectId)
            .toLowerCase()
            .includes(q)
        )
      ) {
        return true;
      }
      const content = String(row.專案內容 ?? "").toLowerCase();
      const note = String(row.備註 ?? "").toLowerCase();
      const teacherNote = String(row.老師備註 ?? "").toLowerCase();
      return content.includes(q) || note.includes(q) || teacherNote.includes(q);
    });
  }, [masterTabFilteredList, masterVisibleCols, deferredMasterSearch, partnerByKolName, financeByProjectId, invoiceSummaryByProjectId]);

  /** 目前分頁內：母專案ID → 子專案列（含子案本身也在篩選結果內者） */
  const masterChildrenByParentId = useMemo(() => {
    const m = new Map<string, MasterRow[]>();
    for (const row of masterTabFilteredList) {
      const parentId = String(row.母專案ID ?? "").trim();
      if (!parentId) continue;
      if (!m.has(parentId)) m.set(parentId, []);
      m.get(parentId)!.push(row);
    }
    for (const [, kids] of m) {
      kids.sort((a, b) =>
        String(a.專案名稱 ?? "").localeCompare(String(b.專案名稱 ?? ""), "zh-Hant")
      );
    }
    return m;
  }, [masterTabFilteredList]);

  /**
   * 大總表主列：只顯示「無母專案」或母專案不在目前清單內的列（孤兒子案）。
   * 有母專案的子案以巢狀縮排列掛在母案下方，避免與母案並列重複。
   * 搜尋命中子案時，會把其母案一併帶進主列以便看到巢狀結果。
   */
  const searchedMasterList = useMemo(() => {
    const q = deferredMasterSearch.trim();
    const idInTab = new Set(
      masterTabFilteredList.map((r) => String(r.專案ID ?? "").trim()).filter(Boolean)
    );

    let pool = masterTabFilteredList;
    if (q) {
      const hitIds = new Set(
        searchedMasterHits.map((r) => String(r.專案ID ?? "").trim()).filter(Boolean)
      );
      for (const row of searchedMasterHits) {
        const parentId = String(row.母專案ID ?? "").trim();
        if (parentId && idInTab.has(parentId)) hitIds.add(parentId);
      }
      pool = masterTabFilteredList.filter((r) => hitIds.has(String(r.專案ID ?? "").trim()));
    }

    const poolIds = new Set(pool.map((r) => String(r.專案ID ?? "").trim()).filter(Boolean));
    return pool.filter((row) => {
      const parentId = String(row.母專案ID ?? "").trim();
      if (!parentId) return true;
      return !poolIds.has(parentId);
    });
  }, [masterTabFilteredList, searchedMasterHits, deferredMasterSearch]);

  /** 搜尋命中子專案時，自動展開其母案樹與任務，以便看到巢狀結果 */
  useEffect(() => {
    const q = deferredMasterSearch.trim();
    if (!q) return;
    for (const row of searchedMasterHits) {
      const parentId = String(row.母專案ID ?? "").trim();
        if (parentId) {
          setExpandedMasterTreeIds((prev) => (prev.includes(parentId) ? prev : [...prev, parentId]));
          return;
        }
    }
  }, [deferredMasterSearch, searchedMasterHits]);

  /**
   * 依「目前子分頁篩選後」是否同時含模式 A 與模式 B 專案，決定表頭角色欄。
   * 單一專案類型分頁時通常只會出現一組角色欄；「全部」且兩種專案並存時仍顯示兩組。
   */
  const { masterColsForDisplay, masterFilteredListHasBothPayoutModes } = useMemo(() => {
    const cols = masterVisibleCols.filter(
      (k) =>
        !MASTER_LIST_HIDDEN_KEYS.has(k) &&
        (canViewMasterInvoiceSummary || k !== "發票摘要") &&
        !MASTER_PAYOUT_MODE_A_COL_KEYS.has(k) &&
        !MASTER_PAYOUT_MODE_B_COL_KEYS.has(k) &&
        !MASTER_PAYOUT_MODE_A_ONLY_COL_KEYS.has(k) &&
        !MASTER_PAYOUT_MODE_B_ONLY_COL_KEYS.has(k) &&
        k !== MASTER_LIST_CONTENT_NOTES_KEY
    );
    /** 固定順序：左側資訊緊湊，內容與備註吃滿右側，減少中間空洞與橫向捲動 */
    const preferredOrder = [
      "專案ID",
      "專案名稱",
      "發票摘要",
      "開案日期",
      "款項進度",
    ];
    const ordered: string[] = [];
    for (const key of preferredOrder) {
      if (cols.includes(key)) ordered.push(key);
    }
    for (const key of cols) {
      if (!ordered.includes(key)) ordered.push(key);
    }
    ordered.push(MASTER_LIST_CONTENT_NOTES_KEY);
    return {
      masterColsForDisplay: ordered,
      masterFilteredListHasBothPayoutModes: false,
    };
  }, [masterVisibleCols, canViewMasterInvoiceSummary]);

  /** 專案詳情／任務提示金額：董事長／管理者，或列上相關人員／任務負責人 */
  const canViewMasterAmountsForRow = useCallback(
    (row: MasterRow | undefined | null) => {
      if (!me || !row) return false;
      if (isFullAccessRole(me.role)) return true;
      return isMasterRowRelatedToUser(
        row,
        (me.name ?? "").trim(),
        (me.email ?? "").trim(),
        taskVisibleProjectIdsForMasterAugment ?? new Set<string>(),
        partnerByKolName
      );
    },
    [me, taskVisibleProjectIdsForMasterAugment, partnerByKolName]
  );
  const canViewSelectedMasterAmounts = useMemo(
    () => canViewMasterAmountsForRow(selectedMaster),
    [canViewMasterAmountsForRow, selectedMaster]
  );

  const searchedPartners = useMemo(
    () =>
      filterRowsBySearch(filteredPartners as unknown as Record<string, unknown>[], partnerSearchCols, deferredPartnersSearch) as unknown as PartnerRow[],
    [filteredPartners, partnerSearchCols, deferredPartnersSearch, filterRowsBySearch]
  );
  const partnersGradeTabs = useMemo(() => {
    const counts = { all: searchedPartners.length, S: 0, A: 0, B: 0, ungraded: 0 };
    for (const p of searchedPartners) {
      const k = partnerGradeKey(p);
      if (k === "S" || k === "A" || k === "B") counts[k] += 1;
      else counts.ungraded += 1;
    }
    return [
      { key: "all" as const, label: "全部", count: counts.all },
      { key: "S" as const, label: "S", count: counts.S },
      { key: "A" as const, label: "A", count: counts.A },
      { key: "B" as const, label: "B", count: counts.B },
      { key: "ungraded" as const, label: "未分級", count: counts.ungraded },
    ];
  }, [searchedPartners]);
  const partnersAfterGradeFilter = useMemo(() => {
    if (partnersGradeFilter === "all") return searchedPartners;
    return searchedPartners.filter((p) => partnerGradeKey(p) === partnersGradeFilter);
  }, [searchedPartners, partnersGradeFilter]);
  const partnersCategory1Tabs = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of partnersAfterGradeFilter) {
      const key = String(p.類別一 ?? "").trim() || "未分類";
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const keys = [...counts.keys()].sort((a, b) => {
      if (a === "未分類") return 1;
      if (b === "未分類") return -1;
      return a.localeCompare(b, "zh-TW");
    });
    return [
      { key: "all", label: "全部", count: partnersAfterGradeFilter.length },
      ...keys.map((key) => ({ key, label: key, count: counts.get(key) ?? 0 })),
    ];
  }, [partnersAfterGradeFilter]);
  const partnersAfterCategory1Filter = useMemo(() => {
    if (partnersCategory1Filter === "all") return partnersAfterGradeFilter;
    if (partnersCategory1Filter === "未分類") {
      return partnersAfterGradeFilter.filter((p) => !String(p.類別一 ?? "").trim());
    }
    return partnersAfterGradeFilter.filter((p) => String(p.類別一 ?? "").trim() === partnersCategory1Filter);
  }, [partnersAfterGradeFilter, partnersCategory1Filter]);
  const partnersCategory2Tabs = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of partnersAfterCategory1Filter) {
      const key = String(p.類別二 ?? "").trim() || "未分類";
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const keys = [...counts.keys()].sort((a, b) => {
      if (a === "未分類") return 1;
      if (b === "未分類") return -1;
      return a.localeCompare(b, "zh-TW");
    });
    return [
      { key: "all", label: "全部", count: partnersAfterCategory1Filter.length },
      ...keys.map((key) => ({ key, label: key, count: counts.get(key) ?? 0 })),
    ];
  }, [partnersAfterCategory1Filter]);
  const partnersFilteredForList = useMemo(() => {
    if (partnersCategory2Filter === "all") return partnersAfterCategory1Filter;
    if (partnersCategory2Filter === "未分類") {
      return partnersAfterCategory1Filter.filter((p) => !String(p.類別二 ?? "").trim());
    }
    return partnersAfterCategory1Filter.filter((p) => String(p.類別二 ?? "").trim() === partnersCategory2Filter);
  }, [partnersAfterCategory1Filter, partnersCategory2Filter]);
  const partnersListPageCount = useMemo(
    () => Math.max(1, Math.ceil(partnersFilteredForList.length / partnersListPageSize)),
    [partnersFilteredForList.length, partnersListPageSize]
  );
  const partnersListPageSafe = Math.min(Math.max(1, partnersListPage), partnersListPageCount);
  const partnersListPageRows = useMemo(() => {
    const start = (partnersListPageSafe - 1) * partnersListPageSize;
    return partnersFilteredForList.slice(start, start + partnersListPageSize);
  }, [partnersFilteredForList, partnersListPageSafe, partnersListPageSize]);
  const selectedPartner = useMemo(
    () => partnersFilteredForList.find((p) => p.PartnerID === selectedPartnerId) ?? null,
    [partnersFilteredForList, selectedPartnerId]
  );
  const partnersApprovedCount = useMemo(() => filteredPartners.length, [filteredPartners]);
  const searchedTasks = useMemo(() => {
    const filtered = filterRowsBySearch(
      tasksLifecycleFilteredList as unknown as Record<string, unknown>[],
      tasksVisibleCols,
      deferredTasksSearch
    ) as unknown as TaskRow[];
    return sortTaskRows(filtered, tasksSortMode);
  }, [tasksLifecycleFilteredList, tasksVisibleCols, deferredTasksSearch, filterRowsBySearch, tasksSortMode]);

  const patchTaskComplete = useCallback(async (task: TaskRow, nextComplete: boolean) => {
    const id = String(task.任務ID ?? "").trim();
    if (!id) return false;
    setTaskCompleteBusyId(id);
    try {
      const res = await fetch("/api/tasks", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ 任務ID: id, 任務完成: nextComplete }),
        cache: "no-store",
      });
      const data = (await safeResJson(res)) as { ok?: boolean; task?: TaskRow; error?: string };
      if (!res.ok || !data.ok || !data.task) return false;
      setTasks((prev) => prev.map((x) => (x.任務ID === id ? data.task! : x)));
      setSelectedTask((prev) => (prev?.任務ID === id ? data.task! : prev));
      return true;
    } catch {
      return false;
    } finally {
      setTaskCompleteBusyId(null);
    }
  }, []);

  const toggleTaskComplete = useCallback(
    (task: TaskRow) => {
      void patchTaskComplete(task, !Boolean(task.任務完成));
    },
    [patchTaskComplete]
  );

  const openCompleteAndAssignNext = useCallback((task: TaskRow) => {
    const creator = String(task.建立者 ?? "").trim();
    const title = String(task.任務 ?? "").trim();
    setAssignNextSourceTask(task);
    setAssignNextForm({
      任務名稱: title ? `回報：${title}` : "",
      任務類型: String(task.任務類型 ?? "").trim(),
      任務負責人: creator,
      到期日: "",
      備註: "",
    });
    setAssignNextError(null);
  }, []);

  const submitCompleteAndAssignNext = useCallback(async () => {
    const source = assignNextSourceTask;
    if (!source?.任務ID) return;
    const pid = String(source.專案ID ?? "").trim();
    const name = assignNextForm.任務名稱.trim();
    if (!pid) {
      setAssignNextError("缺少專案ID");
      return;
    }
    if (!name) {
      setAssignNextError("請填寫下一個任務名稱");
      return;
    }
    setAssignNextSaving(true);
    setAssignNextError(null);
    try {
      const completed = await patchTaskComplete(source, true);
      if (!completed) {
        setAssignNextError("標記原任務完成失敗");
        return;
      }
      const res = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          專案ID: pid,
          專案名稱: source.專案名稱 ?? null,
          任務名稱: name,
          任務類型: assignNextForm.任務類型.trim() || null,
          負責人: assignNextForm.任務負責人.trim() || null,
          備註: assignNextForm.備註.trim() || null,
          到期日: assignNextForm.到期日.trim() || null,
        }),
        cache: "no-store",
      });
      const data = (await safeResJson(res)) as { ok?: boolean; task?: TaskRow; error?: string };
      if (!res.ok || !data.ok || !data.task) {
        setAssignNextError(data.error ?? "新增下一個任務失敗（原任務已完成）");
        return;
      }
      setTasks((prev) => [data.task!, ...prev]);
      setAssignNextSourceTask(null);
    } catch (e) {
      setAssignNextError(e instanceof Error ? e.message : "操作失敗");
    } finally {
      setAssignNextSaving(false);
    }
  }, [assignNextSourceTask, assignNextForm, patchTaskComplete]);

  const taskWorkloadByAssignee = useMemo(() => aggregateTasksByAssignee(searchedTasks), [searchedTasks]);

  const workloadDrillTasks = useMemo(() => {
    if (!workloadDrill) return [];
    return filterTasksForWorkloadDrill(searchedTasks, workloadDrill.assigneeLabel, workloadDrill.kind);
  }, [searchedTasks, workloadDrill]);

  /** 分潤表：依 system_config 的 dedupe 規則在「顯示層」做一次去重（確保 UI 與規則永遠同步） */
  const masterTypeByProjectId = useMemo(() => {
    const m = new Map<string, string>();
    for (const row of masterList) {
      const pid = String(row.專案ID ?? "").trim();
      if (!pid) continue;
      m.set(pid, String(row.專案類型 ?? "").trim());
    }
    return m;
  }, [masterList]);

  const dedupedPayoutForDisplay = useMemo(
    () => dedupePayoutRows(filteredPayout),
    [filteredPayout]
  );

  /** 財務付款作業：不依「領取人」列級過濾，與會計全公司口徑一致 */
  const dedupedPayoutForFinanceEmployee = useMemo(
    () => dedupePayoutRows(payoutList).map((r) => payoutRowForDisplay(r, financeByProjectId)),
    [payoutList, financeByProjectId]
  );

  const payoutForWorkflow = useMemo(
    () => dedupedPayoutForDisplay.map((r) => payoutRowForDisplay(r, financeByProjectId)),
    [dedupedPayoutForDisplay, financeByProjectId]
  );

  const payoutWorkflowFiltered = useMemo(
    () => payoutForWorkflow.filter((r) => payoutRowWorkflowStage(r, financeByProjectId) === payoutWorkflowTab),
    [payoutForWorkflow, payoutWorkflowTab, financeByProjectId]
  );

  const payoutWorkflowCounts = useMemo(() => {
    let pending_vendor = 0;
    let pending_payout = 0;
    let settled = 0;
    for (const r of payoutForWorkflow) {
      const s = payoutRowWorkflowStage(r, financeByProjectId);
      if (s === "pending_vendor") pending_vendor += 1;
      else if (s === "pending_payout") pending_payout += 1;
      else settled += 1;
    }
    return { pending_vendor, pending_payout, settled };
  }, [payoutForWorkflow, financeByProjectId]);

  /** 分潤表頂部儀表：待結帳列的分潤金額加總（同列表②可見範圍與去重後） */
  const payoutPendingVendorAmountSum = useMemo(() => {
    let sum = 0;
    for (const r of payoutForWorkflow) {
      if (payoutRowWorkflowStage(r, financeByProjectId) !== "pending_vendor") continue;
      sum += parseNumericField(r.分潤金額);
    }
    return sum;
  }, [payoutForWorkflow, financeByProjectId]);

  /** 分潤表頂部儀表：待分潤列的分潤金額加總（同列表②可見範圍與去重後） */
  const payoutPendingPayoutAmountSum = useMemo(() => {
    let sum = 0;
    for (const r of payoutForWorkflow) {
      if (payoutRowWorkflowStage(r, financeByProjectId) !== "pending_payout") continue;
      sum += parseNumericField(r.分潤金額);
    }
    return sum;
  }, [payoutForWorkflow, financeByProjectId]);

  /** 分潤表頂部儀表：已分潤列的分潤金額加總（同上口徑） */
  const payoutSettledAmountSum = useMemo(() => {
    let sum = 0;
    for (const r of payoutForWorkflow) {
      if (payoutRowWorkflowStage(r, financeByProjectId) !== "settled") continue;
      sum += parseNumericField(r.分潤金額);
    }
    return sum;
  }, [payoutForWorkflow, financeByProjectId]);

  /** 目前這個人自己的可提領（管理者看全公司時，這張仍只算領取人是本人的列） */
  const myPayoutClaim = useMemo(() => {
    const name = (visibilitySubject?.name ?? "").trim();
    const email = (visibilitySubject?.email ?? "").trim();
    if (!name && !email) return null;
    const mine = payoutForWorkflow.filter((r) => fieldMatchesUser(r.領取人, name, email));
    const claimable = mine.filter(
      (r) => payoutRowWorkflowStage(r, financeByProjectId) === "pending_payout" && !String(r.提領申請日 ?? "").trim()
    );
    const applied = mine.filter(
      (r) => payoutRowWorkflowStage(r, financeByProjectId) === "pending_payout" && String(r.提領申請日 ?? "").trim()
    );
    const paid = mine.filter((r) => payoutRowWorkflowStage(r, financeByProjectId) === "settled");
    const waiting = mine.filter((r) => payoutRowWorkflowStage(r, financeByProjectId) === "pending_vendor");
    const sum = (rows: PayoutRow[]) => rows.reduce((s, r) => s + parseNumericField(r.分潤金額), 0);
    return {
      name: name || email,
      claimable,
      claimableAmount: sum(claimable),
      applied,
      appliedAmount: sum(applied),
      appliedIds: applied.map((r) => String(r.id ?? "")).filter(Boolean),
      paidAmount: sum(paid),
      waitingAmount: sum(waiting),
    };
  }, [payoutForWorkflow, financeByProjectId, visibilitySubject]);

  const selectedClaimRows = useMemo(() => {
    if (!myPayoutClaim) return [];
    const picked = new Set(selectedPayoutClaimIds);
    return myPayoutClaim.claimable.filter((r) => picked.has(String(r.id ?? "")));
  }, [myPayoutClaim, selectedPayoutClaimIds]);
  const selectedWithdrawRows = useMemo(() => {
    if (!myPayoutClaim) return [];
    const picked = new Set(selectedPayoutWithdrawIds);
    return myPayoutClaim.applied.filter((r) => picked.has(String(r.id ?? "")));
  }, [myPayoutClaim, selectedPayoutWithdrawIds]);
  const selectedClaimAmount = useMemo(
    () => selectedClaimRows.reduce((s, r) => s + parseNumericField(r.分潤金額), 0),
    [selectedClaimRows]
  );
  const selectedWithdrawAmount = useMemo(
    () => selectedWithdrawRows.reduce((s, r) => s + parseNumericField(r.分潤金額), 0),
    [selectedWithdrawRows]
  );

  /** 財務「員工分潤付款」：廠商已付、尚未匯款給員工 */
  const financeEmployeePayoutPendingRows = useMemo(
    () => dedupedPayoutForFinanceEmployee.filter((r) => payoutRowWorkflowStage(r, financeByProjectId) === "pending_payout"),
    [dedupedPayoutForFinanceEmployee, financeByProjectId]
  );
  const financeEmployeePayoutPaidRows = useMemo(
    () => dedupedPayoutForFinanceEmployee.filter((r) => String(r.分潤匯款日期 ?? "").trim() !== ""),
    [dedupedPayoutForFinanceEmployee]
  );
  /** 只比「公司要匯出去」的專案：KOL 待匯款／已匯款，或員工分潤待付／已付。廠商付進來不算。 */
  const paidDuplicatePeers = useMemo(() => {
    const outgoing = new Set<string>();
    for (const row of kolRemittanceItems) {
      const pid = String(row.專案ID ?? "").trim();
      if (pid) outgoing.add(pid);
    }
    for (const row of financeEmployeePayoutPendingRows) {
      const pid = String(row.專案ID ?? "").trim();
      if (pid) outgoing.add(pid);
    }
    for (const row of financeEmployeePayoutPaidRows) {
      const pid = String(row.專案ID ?? "").trim();
      if (pid) outgoing.add(pid);
    }
    const peers = buildPaidDuplicatePeers(
      masterList.map((row) => {
        const pid = String(row.專案ID ?? "").trim();
        return {
          專案ID: pid,
          專案名稱: row.專案名稱,
          KOL名稱: row.KOL名稱,
          專案狀態: row.專案狀態,
          母專案ID: row.母專案ID,
          paid: outgoing.has(pid),
        };
      })
    );
    const names = new Map<string, string>();
    for (const row of masterList) {
      const pid = String(row.專案ID ?? "").trim();
      if (pid) names.set(pid, String(row.專案名稱 ?? "").trim() || pid);
    }
    const employeeIds = new Set<string>();
    for (const row of financeEmployeePayoutPendingRows) {
      const pid = String(row.專案ID ?? "").trim();
      if (pid) employeeIds.add(pid);
    }
    for (const row of financeEmployeePayoutPaidRows) {
      const pid = String(row.專案ID ?? "").trim();
      if (pid) employeeIds.add(pid);
    }
    const kolIds = new Set<string>();
    for (const row of kolRemittanceItems) {
      const pid = String(row.專案ID ?? "").trim();
      if (pid) kolIds.add(pid);
    }
    return {
      employee: paidDuplicateAlertLines(peers, names, employeeIds),
      kol: paidDuplicateAlertLines(peers, names, kolIds),
    };
  }, [masterList, kolRemittanceItems, financeEmployeePayoutPendingRows, financeEmployeePayoutPaidRows]);
  const financeEmployeePayoutClaimedRows = useMemo(
    () => financeEmployeePayoutPendingRows.filter((r) => String(r.提領申請日 ?? "").trim()),
    [financeEmployeePayoutPendingRows]
  );
  const financeEmployeePayoutBaseRows = useMemo(() => {
    if (financeEmployeePayoutTab === "paid") return financeEmployeePayoutPaidRows;
    if (financeEmployeePayoutTab === "claimed") return financeEmployeePayoutClaimedRows;
    return [...financeEmployeePayoutPendingRows].sort((a, b) => {
      const ac = String(a.提領申請日 ?? "").trim() ? 0 : 1;
      const bc = String(b.提領申請日 ?? "").trim() ? 0 : 1;
      return ac - bc;
    });
  }, [financeEmployeePayoutTab, financeEmployeePayoutPendingRows, financeEmployeePayoutClaimedRows, financeEmployeePayoutPaidRows]);
  const financeEmployeeWorkflowCounts = useMemo(() => {
    let pending_vendor = 0;
    let pending_payout = 0;
    for (const r of dedupedPayoutForFinanceEmployee) {
      const s = payoutRowWorkflowStage(r, financeByProjectId);
      if (s === "pending_vendor") pending_vendor += 1;
      else if (s === "pending_payout") pending_payout += 1;
    }
    return { pending_vendor, pending_payout };
  }, [dedupedPayoutForFinanceEmployee, financeByProjectId]);

  const financeEmployeePayoutCounts = useMemo(() => {
    let pending = 0;
    let pendingAmount = 0;
    let claimed = 0;
    let claimedAmount = 0;
    let paid = 0;
    let paidAmount = 0;
    for (const r of dedupedPayoutForFinanceEmployee) {
      const amt = parseNumericField(r.分潤金額);
      if (payoutRowWorkflowStage(r, financeByProjectId) === "pending_payout") {
        pending += 1;
        pendingAmount += amt;
        if (String(r.提領申請日 ?? "").trim()) {
          claimed += 1;
          claimedAmount += amt;
        }
      }
      if (String(r.分潤匯款日期 ?? "").trim()) {
        paid += 1;
        paidAmount += amt;
      }
    }
    return { pending, pendingAmount, claimed, claimedAmount, paid, paidAmount };
  }, [dedupedPayoutForFinanceEmployee, financeByProjectId]);
  const kolRemittancePendingItems = useMemo(
    () => kolRemittanceItems.filter((r) => r.結帳狀態 === "待匯款"),
    [kolRemittanceItems]
  );
  const kolRemittanceRemittedItems = useMemo(
    () => kolRemittanceItems.filter((r) => r.結帳狀態 === "已匯款"),
    [kolRemittanceItems]
  );
  const kolRemittanceBaseItems = useMemo(
    () => (financeKolRemittanceTab === "pending" ? kolRemittancePendingItems : kolRemittanceRemittedItems),
    [financeKolRemittanceTab, kolRemittancePendingItems, kolRemittanceRemittedItems]
  );
  const selectedKolRemitRows = useMemo(() => {
    const set = new Set(selectedKolRemitPids);
    return kolRemittancePendingItems.filter((r) => set.has(r.專案ID));
  }, [kolRemittancePendingItems, selectedKolRemitPids]);
  const selectedKolRemitLaborRows = useMemo(
    () => selectedKolRemitRows.filter((r) => r.請款方式 === "勞務報酬"),
    [selectedKolRemitRows]
  );
  const kolLaborRowsOnTab = useMemo(
    () => kolRemittanceBaseItems.filter((r) => r.請款方式 === "勞務報酬"),
    [kolRemittanceBaseItems]
  );
  const neverDownloadedKolLaborRows = useMemo(
    () => kolLaborRowsOnTab.filter((r) => !String(r.勞報下載時間 ?? "").trim()),
    [kolLaborRowsOnTab]
  );
  /** 同一輪批次下載的注記會落在很短的時間內。用來重抓剛剛那一批，不含更早下載過的列。 */
  const latestKolLaborBatchRows = useMemo(() => {
    const downloaded = kolLaborRowsOnTab
      .map((row) => ({ row, at: Date.parse(String(row.勞報下載時間 ?? "").trim()) }))
      .filter((item) => Number.isFinite(item.at));
    if (downloaded.length === 0) return [];
    const latest = Math.max(...downloaded.map((item) => item.at));
    const windowMs = 15 * 60 * 1000;
    return downloaded.filter((item) => latest - item.at <= windowMs).map((item) => item.row);
  }, [kolLaborRowsOnTab]);
  const kolLaborDownloadRows =
    neverDownloadedKolLaborRows.length > 0 ? neverDownloadedKolLaborRows : latestKolLaborBatchRows;
  const selectedKolRemitTotal = useMemo(
    () =>
      selectedKolRemitRows.reduce((sum, r) => {
        const draft = kolRemitDrafts[r.專案ID];
        const amt =
          draft?.匯款金額 ||
          (r.請款方式 === "勞務報酬" ? r.實領金額 || r.給付總額 || r.KOL費用未稅 : r.KOL費用未稅);
        return sum + parseNumericField(amt);
      }, 0),
    [selectedKolRemitRows, kolRemitDrafts]
  );
  const selectedKolRemitTaxIncludedTotal = useMemo(
    () => kolRemitTaxIncludedTotal(selectedKolRemitRows),
    [selectedKolRemitRows]
  );
  const kolRemittanceCounts = useMemo(() => {
    let pending = 0;
    let pendingAmount = 0;
    let remitted = 0;
    let remittedAmount = 0;
    const pendingRows: typeof kolRemittanceItems = [];
    for (const r of kolRemittanceItems) {
      const amt = parseNumericField(r.KOL費用未稅);
      if (r.結帳狀態 === "待匯款") {
        pending += 1;
        pendingAmount += amt;
        pendingRows.push(r);
      } else if (r.結帳狀態 === "已匯款") {
        remitted += 1;
        remittedAmount += parseNumericField(r.KOL匯款金額) || amt;
      }
    }
    return {
      pending,
      pendingAmount,
      pendingTaxIncludedAmount: kolRemitTaxIncludedTotal(pendingRows),
      remitted,
      remittedAmount,
    };
  }, [kolRemittanceItems]);
  const searchedKolRemittanceItems = useMemo(() => {
    const q = deferredKolRemittanceSearch.trim().toLowerCase();
    if (!q) return kolRemittanceBaseItems;
    return kolRemittanceBaseItems.filter((r) =>
      [r.專案ID, r.專案名稱, r.KOL名稱, r.KOL發票號碼, r.KOL匯款日期, r.KOL匯款金額]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q))
    );
  }, [kolRemittanceBaseItems, deferredKolRemittanceSearch]);
  const searchedKolAdvanceCandidates = useMemo(() => {
    const q = kolAdvanceSearch.trim().toLowerCase();
    if (!q) return kolAdvanceCandidates;
    return kolAdvanceCandidates.filter((r) =>
      [r.專案ID, r.專案名稱, r.KOL名稱]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q))
    );
  }, [kolAdvanceCandidates, kolAdvanceSearch]);
  const financeEmployeePayoutSearchCols = useMemo(
    () => ["專案ID", "專案名稱", "領取人", "分潤類型", "分潤金額", "分潤匯款日期"] as const,
    []
  );
  const searchedFinanceEmployeePayout = useMemo(
    () =>
      filterRowsBySearch(
        financeEmployeePayoutBaseRows as unknown as Record<string, unknown>[],
        financeEmployeePayoutSearchCols as unknown as string[],
        deferredFinanceEmployeePayoutSearch
      ) as unknown as PayoutRow[],
    [
      financeEmployeePayoutBaseRows,
      financeEmployeePayoutSearchCols,
      deferredFinanceEmployeePayoutSearch,
      filterRowsBySearch,
    ]
  );
  const financeEmployeePayoutListTotal = useMemo(
    () => sumNumericColumn(searchedFinanceEmployeePayout as unknown as Record<string, unknown>[], "分潤金額"),
    [searchedFinanceEmployeePayout]
  );
  const financeEmployeePaidDayGroups = useMemo(
    () => (financeEmployeePayoutTab === "paid" ? groupPayoutRowsByRemitDate(searchedFinanceEmployeePayout) : []),
    [financeEmployeePayoutTab, searchedFinanceEmployeePayout]
  );

  const searchedPayout = useMemo(
    () =>
      filterRowsBySearch(
        payoutWorkflowFiltered as unknown as Record<string, unknown>[],
        payoutVisibleCols,
        deferredPayoutSearch
      ) as unknown as PayoutRow[],
    [payoutWorkflowFiltered, payoutVisibleCols, deferredPayoutSearch, filterRowsBySearch]
  );
  const payoutListTotal = useMemo(
    () => sumNumericColumn(searchedPayout as unknown as Record<string, unknown>[], "分潤金額"),
    [searchedPayout]
  );
  const payoutSettledDayGroups = useMemo(
    () => (payoutWorkflowTab === "settled" ? groupPayoutRowsByRemitDate(searchedPayout) : []),
    [payoutWorkflowTab, searchedPayout]
  );

  function payoutRowClaimKind(row: PayoutRow): "claim" | "withdraw" | null {
    if (!myPayoutClaim) return null;
    const name = (visibilitySubject?.name ?? "").trim();
    const email = (visibilitySubject?.email ?? "").trim();
    if (!fieldMatchesUser(row.領取人, name, email)) return null;
    if (payoutRowWorkflowStage(row, financeByProjectId) !== "pending_payout") return null;
    if (!String(row.id ?? "").trim()) return null;
    return String(row.提領申請日 ?? "").trim() ? "withdraw" : "claim";
  }

  const payoutClaimIdsInView = useMemo(() => {
    const claim: string[] = [];
    const withdraw: string[] = [];
    for (const row of searchedPayout) {
      const kind = payoutRowClaimKind(row);
      const id = String(row.id ?? "").trim();
      if (!kind || !id) continue;
      if (kind === "withdraw") withdraw.push(id);
      else claim.push(id);
    }
    return { claim, withdraw };
  }, [searchedPayout, myPayoutClaim, visibilitySubject, financeByProjectId]);

  const showPayoutClaimChecks =
    payoutWorkflowTab === "pending_payout" &&
    !!myPayoutClaim &&
    (myPayoutClaim.claimable.length > 0 || myPayoutClaim.applied.length > 0);

  const allPayoutClaimInViewSelected =
    payoutClaimIdsInView.claim.length + payoutClaimIdsInView.withdraw.length > 0 &&
    payoutClaimIdsInView.claim.every((id) => selectedPayoutClaimIds.includes(id)) &&
    payoutClaimIdsInView.withdraw.every((id) => selectedPayoutWithdrawIds.includes(id));

  function togglePayoutClaimId(kind: "claim" | "withdraw", id: string, on: boolean) {
    const setter = kind === "claim" ? setSelectedPayoutClaimIds : setSelectedPayoutWithdrawIds;
    setter((prev) => (on ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((x) => x !== id)));
  }

  function toggleAllPayoutClaimsInView(on: boolean) {
    const claimSet = new Set(payoutClaimIdsInView.claim);
    const withdrawSet = new Set(payoutClaimIdsInView.withdraw);
    setSelectedPayoutClaimIds((prev) =>
      on ? [...new Set([...prev, ...payoutClaimIdsInView.claim])] : prev.filter((id) => !claimSet.has(id))
    );
    setSelectedPayoutWithdrawIds((prev) =>
      on ? [...new Set([...prev, ...payoutClaimIdsInView.withdraw])] : prev.filter((id) => !withdrawSet.has(id))
    );
  }

  const searchedFinance = useMemo(
    () => filterRowsBySearch(finance as unknown as Record<string, unknown>[], financeVisibleCols, deferredFinanceSearch),
    [finance, financeVisibleCols, deferredFinanceSearch, filterRowsBySearch]
  );
  const invoiceProjectSearchTextById = useMemo(() => {
    const m = new Map<string, string>();
    for (const opt of invoiceProjectOptions) {
      m.set(opt.id, String(opt.searchText ?? "").toLowerCase());
    }
    return m;
  }, [invoiceProjectOptions]);

  /** 發票搜尋：除可見欄位外，也比對對應專案的「專案名稱」（畫面上顯示名稱，列資料僅存專案ID） */
  const searchedInvoices = useMemo(() => {
    const q = deferredInvoicesSearch.trim().toLowerCase();
    if (!q) return monthFilteredInvoices as unknown as Record<string, unknown>[];
    const keys = invoicesVisibleCols;
    return (monthFilteredInvoices as unknown as Record<string, unknown>[]).filter((row) => {
      if (keys.some((k) => String(row[k] ?? "").toLowerCase().includes(q))) return true;
      const pid = String(row.專案ID ?? "").trim();
      if (!pid) return false;
      return (invoiceProjectSearchTextById.get(pid) ?? "").includes(q);
    });
  }, [
    monthFilteredInvoices,
    invoicesVisibleCols,
    deferredInvoicesSearch,
    invoiceProjectSearchTextById,
  ]);
  const invoicesSortedForDisplay = useMemo(
    () => applyInvoiceListSort(searchedInvoices as unknown as InvoiceRow[], invoiceListDateSortMode),
    [searchedInvoices, invoiceListDateSortMode]
  );
  const invoicesListTotal = useMemo(
    () => sumNumericColumn(invoicesSortedForDisplay as unknown as Record<string, unknown>[], "發票金額含稅"),
    [invoicesSortedForDisplay]
  );
  const searchedPaymentRecords = useMemo(
    () =>
      filterRowsBySearch(
        paymentRecords as unknown as Record<string, unknown>[],
        paymentRecordsVisibleCols,
        deferredPaymentRecordsSearch
      ) as unknown as PaymentRecordRow[],
    [paymentRecords, paymentRecordsVisibleCols, deferredPaymentRecordsSearch, filterRowsBySearch]
  );
  const paymentRecordsListTotal = useMemo(
    () => sumNumericColumn(searchedPaymentRecords as unknown as Record<string, unknown>[], "付款金額"),
    [searchedPaymentRecords]
  );
  /** 付款記錄曾填過的付款對象（快速選擇） */
  const paymentRecipientSuggestions = useMemo(() => {
    const names = new Set<string>();
    for (const r of paymentRecords) {
      const n = String(r.付款對象 ?? "").trim();
      if (n) names.add(n);
    }
    return [...names].sort((a, b) => a.localeCompare(b, "zh-TW"));
  }, [paymentRecords]);
  const visibleMasterRows = useMemo(
    () => searchedMasterList.slice(0, masterRenderCount),
    [searchedMasterList, masterRenderCount]
  );
  /** 未完成任務數按專案預先加總，避免每張卡片都掃一遍 tasks */
  const openTaskCountByProjectId = useMemo(() => {
    const map = new Map<string, number>();
    for (const t of tasks) {
      if (Boolean(t.任務完成)) continue;
      const id = String(t.專案ID ?? "").trim().toLowerCase();
      if (!id) continue;
      map.set(id, (map.get(id) ?? 0) + 1);
    }
    return map;
  }, [tasks]);
  const expandedMasterTreeIdSet = useMemo(() => new Set(expandedMasterTreeIds), [expandedMasterTreeIds]);
  const selectedMasterProjectId = String(selectedMaster?.專案ID ?? "").trim();
  /** 大總表巢狀列：僅在母案「展開子專案」時插入子列（預設收合） */
  const visibleMasterDisplayItems = useMemo(() => {
    type Item = { row: MasterRow; depth: number; rowIndex: number };
    const items: Item[] = [];
    let rowIndex = 0;
    const treeOpen = expandedMasterTreeIdSet;
    const walk = (row: MasterRow, depth: number) => {
      items.push({ row, depth, rowIndex: rowIndex++ });
      const pid = String(row.專案ID ?? "").trim();
      if (!pid || !treeOpen.has(pid)) return;
      const kids = masterChildrenByParentId.get(pid) ?? [];
      for (const kid of kids) walk(kid, depth + 1);
    };
    for (const row of visibleMasterRows) walk(row, 0);
    return items;
  }, [visibleMasterRows, masterChildrenByParentId, expandedMasterTreeIdSet]);
  const selectedMasterProjectIdRef = useRef(selectedMasterProjectId);
  selectedMasterProjectIdRef.current = selectedMasterProjectId;
  const masterDetailPaneRef = useRef(masterDetailPane);
  masterDetailPaneRef.current = masterDetailPane;
  const selectMasterFromCard = useCallback((row: MasterRow, pane: "project" | "tasks") => {
    const pid = String(row.專案ID ?? "").trim();
    const same =
      selectedMasterProjectIdRef.current === pid && masterDetailPaneRef.current === pane;
    setSelectedMaster(row);
    setMasterDetailPane(pane);
    startTransition(() => {
      setIsEditingMaster(false);
      setSaveMasterError(null);
    });
    window.requestAnimationFrame(() => {
      document.getElementById("master-detail-dock")?.scrollIntoView({
        behavior: same ? "auto" : "smooth",
        block: "nearest",
      });
    });
  }, []);
  const selectMasterProjectFromCard = useCallback(
    (row: MasterRow) => selectMasterFromCard(row, "project"),
    [selectMasterFromCard]
  );
  const selectMasterTasksFromCard = useCallback(
    (row: MasterRow) => selectMasterFromCard(row, "tasks"),
    [selectMasterFromCard]
  );
  const toggleMasterTreeFromCard = useCallback(
    (e: ReactMouseEvent, projectId: string) => {
      e.stopPropagation();
      const id = String(projectId ?? "").trim();
      if (!id) return;
      setExpandedMasterTreeIds((prev) => {
        if (prev.includes(id)) {
          const hideIds = new Set<string>();
          const collect = (parentId: string) => {
            for (const kid of masterChildrenByParentId.get(parentId) ?? []) {
              const kidId = String(kid.專案ID ?? "").trim();
              if (!kidId || hideIds.has(kidId)) continue;
              hideIds.add(kidId);
              collect(kidId);
            }
          };
          collect(id);
          setExpandedProjectId((cur) => (cur && hideIds.has(String(cur).trim()) ? null : cur));
          return prev.filter((x) => x !== id && !hideIds.has(x));
        }
        return [...prev, id];
      });
    },
    [masterChildrenByParentId]
  );
  const visiblePayoutRows = useMemo(
    () => searchedPayout.slice(0, payoutRenderCount),
    [searchedPayout, payoutRenderCount]
  );
  const visibleTasksRows = useMemo(
    () => searchedTasks.slice(0, tasksRenderCount),
    [searchedTasks, tasksRenderCount]
  );
  const visibleFinanceRows = useMemo(
    () => searchedFinance.slice(0, financeRenderCount),
    [searchedFinance, financeRenderCount]
  );
  const invoiceListPageCount = useMemo(
    () => Math.max(1, Math.ceil(invoicesSortedForDisplay.length / invoiceListPageSize)),
    [invoicesSortedForDisplay.length, invoiceListPageSize]
  );
  const invoiceListPageSafe = Math.min(Math.max(1, invoiceListPage), invoiceListPageCount);
  const visibleInvoicesRows = useMemo(() => {
    const start = (invoiceListPageSafe - 1) * invoiceListPageSize;
    return invoicesSortedForDisplay.slice(start, start + invoiceListPageSize);
  }, [invoicesSortedForDisplay, invoiceListPageSafe, invoiceListPageSize]);
  const visibleInvoiceIds = useMemo(
    () => visibleInvoicesRows.map((inv) => inv.id).filter((id): id is string => typeof id === "string" && id.trim() !== ""),
    [visibleInvoicesRows]
  );
  const visiblePaymentRecordsRows = useMemo(
    () => searchedPaymentRecords.slice(0, paymentRecordsRenderCount),
    [searchedPaymentRecords, paymentRecordsRenderCount]
  );

  async function updateProjectStatusInline(row: MasterRow, nextStatus: string) {
    const id = String(row.id ?? "").trim();
    if (!id || inlineStatusSavingId) return;
    const currentStatus = String(row.專案狀態 ?? "").trim();
    if (nextStatus.trim() === currentStatus) return;
    setInlineStatusError(null);
    setInlineStatusSavingId(id);
    try {
      const res = await fetch("/api/master", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          id,
          專案名稱: row.專案名稱 ?? "",
          專案類型: row.專案類型 ?? "",
          專案狀態: nextStatus,
          長期案: Boolean(row.長期案),
          狀態確認日期: normalizeDateForInput(row.狀態確認日期),
          開案日期: normalizeDateForInput(row.開案日期),
          廠商預計付款日: normalizeDateForInput(row.廠商預計付款日),
          專案資料夾: row.專案資料夾 ?? "",
          專案總金額未稅: row.專案總金額未稅 ?? "",
          專案成本: row.專案成本 ?? "",
          KOL費用未稅: row.KOL費用未稅 ?? "",
          KOL應收額外成本: row.KOL應收額外成本 ?? "",
          專案營收: calc專案營收(row.專案總金額未稅 ?? "", row.專案成本 ?? "", row.KOL費用未稅 ?? ""),
          專案費用類型: row.專案費用類型 ?? "",
          KOL名稱: row.KOL名稱 ?? "",
          經紀人: row.經紀人 ?? "",
          廠商名稱: row.廠商名稱 ?? "",
          統一編號: row.統一編號 ?? "",
          收件人Email: row.收件人Email ?? "",
          發票品名: row.發票品名 ?? "",
          專案BDPM: row.專案BDPM ?? "",
          專案引薦人: row.專案引薦人 ?? "",
          專案開發人: row.專案開發人 ?? "",
          專案管理員: row.專案管理員 ?? "",
          執行管理員: row.執行管理員 ?? "",
          專案內容: row.專案內容 ?? "",
          備註: row.備註 ?? "",
          老師備註: row.老師備註 ?? "",
        }),
      });
      const data = (await safeResJson(res)) as { ok?: boolean; error?: string; master?: MasterRow };
      if (!res.ok || !data.ok || !data.master) {
        setInlineStatusError(data.error ?? "更新專案狀態失敗");
        return;
      }
      setMasterList((prev) => prev.map((r) => (r.id === data.master!.id ? data.master! : r)));
      setSelectedMaster((prev) => {
        if (!prev || prev.id !== data.master!.id) return prev;
        return data.master!;
      });
      if (masterEditLogsOpen) void fetchMasterEditLogs(data.master.專案ID);
      else setMasterEditLogsLoadedFor("");
      await refreshDashboardData(["master", "payout", "finance"]);
    } catch (err) {
      setInlineStatusError(err instanceof Error ? err.message : "更新專案狀態失敗");
    } finally {
      setInlineStatusSavingId(null);
    }
  }

  const changeMasterStatusFromCard = useCallback((row: MasterRow, next: string) => {
    void updateProjectStatusInline(row, next);
  }, [inlineStatusSavingId, masterEditLogsOpen]);

  useEffect(() => {
    if (activeSection !== "master") return;
    setMasterRenderCount(RENDER_CHUNK_SIZE);
    if (searchedMasterList.length <= RENDER_CHUNK_SIZE) return;
    let timer: number | undefined;
    const tick = () => {
      setMasterRenderCount((prev) => {
        const next = Math.min(prev + RENDER_CHUNK_SIZE, searchedMasterList.length);
        if (next < searchedMasterList.length) timer = window.setTimeout(tick, 0);
        return next;
      });
    };
    timer = window.setTimeout(tick, 0);
    return () => { if (timer) window.clearTimeout(timer); };
  }, [activeSection, searchedMasterList.length]);

  useEffect(() => {
    if (activeSection !== "partners") return;
    setPartnersListPage(1);
    setPartnersGradeFilter("all");
    setPartnersCategory1Filter("all");
    setPartnersCategory2Filter("all");
    setPartnerDetailMobileOpen(false);
  }, [activeSection, deferredPartnersSearch]);

  useEffect(() => {
    if (activeSection !== "partners" || !selectedPartnerId) {
      setPartnerEditLogs([]);
      return;
    }
    fetchPartnerEditLogs(selectedPartnerId);
  }, [activeSection, selectedPartnerId, fetchPartnerEditLogs]);

  useEffect(() => {
    setPartnersListPage(1);
    setPartnersCategory2Filter("all");
  }, [partnersGradeFilter, partnersCategory1Filter]);

  useEffect(() => {
    setPartnersListPage(1);
  }, [partnersCategory2Filter, partnersListPageSize]);

  useEffect(() => {
    if (partnersListPage > partnersListPageCount) {
      setPartnersListPage(partnersListPageCount);
    }
  }, [partnersListPage, partnersListPageCount]);

  useEffect(() => {
    if (partnersFilteredForList.length === 0) {
      setSelectedPartnerId(null);
      return;
    }
    if (!selectedPartnerId || !partnersFilteredForList.some((p) => p.PartnerID === selectedPartnerId)) {
      setSelectedPartnerId(partnersFilteredForList[0].PartnerID ?? null);
    }
  }, [partnersFilteredForList, selectedPartnerId]);

  useEffect(() => {
    if (activeSection !== "payout") return;
    setPayoutRenderCount(RENDER_CHUNK_SIZE);
    if (searchedPayout.length <= RENDER_CHUNK_SIZE) return;
    let timer: number | undefined;
    const tick = () => {
      setPayoutRenderCount((prev) => {
        const next = Math.min(prev + RENDER_CHUNK_SIZE, searchedPayout.length);
        if (next < searchedPayout.length) timer = window.setTimeout(tick, 0);
        return next;
      });
    };
    timer = window.setTimeout(tick, 0);
    return () => { if (timer) window.clearTimeout(timer); };
  }, [activeSection, searchedPayout.length, payoutWorkflowTab]);

  useEffect(() => {
    if (activeSection !== "tasks") return;
    setTasksRenderCount(RENDER_CHUNK_SIZE);
    if (searchedTasks.length <= RENDER_CHUNK_SIZE) return;
    let timer: number | undefined;
    const tick = () => {
      setTasksRenderCount((prev) => {
        const next = Math.min(prev + RENDER_CHUNK_SIZE, searchedTasks.length);
        if (next < searchedTasks.length) timer = window.setTimeout(tick, 0);
        return next;
      });
    };
    timer = window.setTimeout(tick, 0);
    return () => { if (timer) window.clearTimeout(timer); };
  }, [activeSection, searchedTasks.length]);

  useEffect(() => {
    if (activeSection !== "finance" || financeSubTab !== "byProject") return;
    setFinanceRenderCount(RENDER_CHUNK_SIZE);
    if (searchedFinance.length <= RENDER_CHUNK_SIZE) return;
    let timer: number | undefined;
    const tick = () => {
      setFinanceRenderCount((prev) => {
        const next = Math.min(prev + RENDER_CHUNK_SIZE, searchedFinance.length);
        if (next < searchedFinance.length) timer = window.setTimeout(tick, 0);
        return next;
      });
    };
    timer = window.setTimeout(tick, 0);
    return () => { if (timer) window.clearTimeout(timer); };
  }, [activeSection, financeSubTab, searchedFinance.length]);

  useEffect(() => {
    setInvoiceListPage(1);
  }, [
    invoiceLedgerTab,
    invoiceMonthTab,
    deferredInvoicesSearch,
    invoiceListDateSortMode,
    financeSubTab,
    invoiceListPageSize,
  ]);

  useEffect(() => {
    if (invoiceListPage > invoiceListPageCount) {
      setInvoiceListPage(invoiceListPageCount);
    }
  }, [invoiceListPage, invoiceListPageCount]);

  useEffect(() => {
    setSelectedInvoiceIds((prev) => prev.filter((id) => invoices.some((inv) => inv.id === id)));
  }, [invoices]);

  useEffect(() => {
    if (!invoiceMonthTabs.some((tab) => tab.key === invoiceMonthTab)) {
      setInvoiceMonthTab("all");
    }
  }, [invoiceMonthTab, invoiceMonthTabs]);

  useEffect(() => {
    if (activeSection !== "finance" || financeSubTab !== "payments") return;
    setPaymentRecordsRenderCount(RENDER_CHUNK_SIZE);
    if (searchedPaymentRecords.length <= RENDER_CHUNK_SIZE) return;
    let timer: number | undefined;
    const tick = () => {
      setPaymentRecordsRenderCount((prev) => {
        const next = Math.min(prev + RENDER_CHUNK_SIZE, searchedPaymentRecords.length);
        if (next < searchedPaymentRecords.length) timer = window.setTimeout(tick, 0);
        return next;
      });
    };
    timer = window.setTimeout(tick, 0);
    return () => { if (timer) window.clearTimeout(timer); };
  }, [activeSection, financeSubTab, searchedPaymentRecords.length]);

  const deferredPaymentSubmissionsSearch = useDeferredValue(paymentSubmissionsSearch);
  const searchedPaymentSubmissions = useMemo(() => {
    const q = deferredPaymentSubmissionsSearch.trim().toLowerCase();
    if (!q) return paymentSubmissions;
    return paymentSubmissions.filter((r) => {
      const hay = [
        r.專案ID,
        r.專案名稱,
        r.匯款單位,
        r.匯款末五碼,
        r.匯款日期,
        r.匯款金額,
        r.備註,
        r.聯絡人,
        r.聯絡Email,
      ]
        .map((x) => String(x ?? "").toLowerCase())
        .join(" ");
      return hay.includes(q);
    });
  }, [paymentSubmissions, deferredPaymentSubmissionsSearch]);

  useEffect(() => {
    // 切換選取專案時，重置編輯狀態並同步表單
    if (!selectedMaster) {
      setIsEditingMaster(false);
      setSaveMasterError(null);
      return;
    }
    setIsEditingMaster(false);
    setSaveMasterError(null);
    setEditMasterForm({
      專案名稱: selectedMaster.專案名稱 ?? "",
      專案類型: selectedMaster.專案類型 ?? "",
      專案狀態: selectedMaster.專案狀態 ?? "",
      長期案: Boolean(selectedMaster.長期案),
      母專案ID: selectedMaster.母專案ID ?? "",
      合約連結: selectedMaster.合約連結 ?? "",
      狀態確認日期: normalizeDateForInput(selectedMaster.狀態確認日期),
      開案日期: normalizeDateForInput(selectedMaster.開案日期),
      廠商預計付款日: normalizeDateForInput(selectedMaster.廠商預計付款日),
      專案資料夾: selectedMaster.專案資料夾 ?? "",
      專案總金額未稅: selectedMaster.專案總金額未稅 ?? "",
      專案成本: selectedMaster.專案成本 ?? "",
      KOL費用未稅: selectedMaster.KOL費用未稅 ?? "",
      KOL應收額外成本: selectedMaster.KOL應收額外成本 ?? "",
      專案營收: calc專案營收(
        selectedMaster.專案總金額未稅 ?? "",
        selectedMaster.專案成本 ?? "",
        selectedMaster.KOL費用未稅 ?? ""
      ),
      專案費用類型: selectedMaster.專案費用類型 ?? "",
      KOL名稱: selectedMaster.KOL名稱 ?? "",
      經紀人: selectedMaster.經紀人 ?? "",
      主管: selectedMaster.主管 ?? "",
      KOL開發者: selectedMaster.KOL開發者 ?? "",
      廠商名稱: selectedMaster.廠商名稱 ?? "",
      統一編號: selectedMaster.統一編號 ?? "",
      收件人Email: selectedMaster.收件人Email ?? "",
      發票品名: selectedMaster.發票品名 ?? "",
      專案BDPM: selectedMaster.專案BDPM ?? "",
      專案BDPM分潤成數: selectedMaster.專案BDPM分潤成數 ?? "",
      專案引薦人: selectedMaster.專案引薦人 ?? "",
      專案引薦人分潤成數: selectedMaster.專案引薦人分潤成數 ?? "",
      專案開發人: selectedMaster.專案開發人 ?? "",
      專案開發人分潤成數: selectedMaster.專案開發人分潤成數 ?? "",
      專案管理員: selectedMaster.專案管理員 ?? "",
      專案管理員分潤成數: selectedMaster.專案管理員分潤成數 ?? "",
      執行管理員: selectedMaster.執行管理員 ?? "",
      執行管理員分潤成數: selectedMaster.執行管理員分潤成數 ?? "",
      直屬主管: selectedMaster.直屬主管 ?? "",
      直屬主管分潤成數: selectedMaster.直屬主管分潤成數 ?? "",
      專案內容: selectedMaster.專案內容 ?? "",
      備註: selectedMaster.備註 ?? "",
      老師備註: selectedMaster.老師備註 ?? "",
    });
  }, [selectedMaster]);

  const editUserEmailRef = useRef("");
  useEffect(() => {
    if (!selectedUserForVisibility) {
      editUserEmailRef.current = "";
      setVisibilityTables([]);
      setVisibilityColumns({});
      setVisibilityError(null);
      setEditUserForm({ name: "", role: "", dept: "", scope: "", 直屬主管: "" });
      setEditUserError(null);
      setProfileSavedHint(null);
      setUserSettingsTab("profile");
      setResetPasswordForm({ password: "", confirm: "" });
      setResetPasswordNotice(null);
      return;
    }
    const email = selectedUserForVisibility.email;
    if (editUserEmailRef.current === email) {
      setEditUserForm((form) => ({
        ...form,
        直屬主管: selectedUserForVisibility.直屬主管 ?? form.直屬主管,
      }));
      return;
    }
    editUserEmailRef.current = email;
    setProfileSavedHint(null);
    setEditUserForm({
      name: selectedUserForVisibility.name ?? "",
      role: selectedUserForVisibility.role ?? "",
      dept: selectedUserForVisibility.dept ?? "",
      scope: selectedUserForVisibility.scope ?? "",
      直屬主管: selectedUserForVisibility.直屬主管 ?? "",
    });
    setEditUserError(null);
    setUserSettingsTab("profile");
    setResetPasswordForm({ password: "", confirm: "" });
    setResetPasswordNotice(null);
    fetch(`/api/user-visibility?email=${encodeURIComponent(selectedUserForVisibility.email)}`, { cache: "no-store" })
      .then(safeResJson)
      .then((res) => {
        const d = res as {
          ok?: boolean;
          visibility?: { tables?: string[]; columns?: Record<string, string[]>; overview_kpis?: string[] | null };
        };
        if (d.ok && d.visibility) {
          const tables = d.visibility.tables ?? [];
          let cols = d.visibility.columns ?? {};
          const legacy = d.visibility.overview_kpis;
          if (
            (!cols.overview || cols.overview.length === 0) &&
            Array.isArray(legacy) &&
            legacy.length > 0
          ) {
            cols = { ...cols, overview: [...legacy] };
          }
          let nextTables = tables;
          if (cols.overview && cols.overview.length > 0 && !nextTables.includes("overview")) {
            nextTables = [...nextTables, "overview"];
          }
          setVisibilityTables(nextTables);
          setVisibilityColumns(cols);
        } else {
          setVisibilityTables([]);
          setVisibilityColumns({});
        }
      })
      .catch(() => {
        setVisibilityTables([]);
        setVisibilityColumns({});
      });
  }, [selectedUserForVisibility]);

  useEffect(() => {
    if (!selectedTask) return;
    setEditTaskForm({
      任務名稱: selectedTask.任務 ?? "",
      任務類型: selectedTask.任務類型 ?? "",
      任務負責人: selectedTask.任務負責人 ?? "",
      到期日: selectedTask.到期日?.trim() ? selectedTask.到期日.trim().slice(0, 10) : "",
      任務完成: Boolean(selectedTask.任務完成),
      備註: selectedTask.備註 ?? "",
    });
  }, [selectedTask]);

  useEffect(() => {
    const pid = String(selectedMaster?.專案ID ?? "").trim();
    if (!pid) {
      setMasterKolInvoiceForm({ KOL發票號碼: "", KOL發票日期: "", KOL發票金額: "", KOL發票備註: "" });
      setMasterKolInvoiceNotice(null);
      setMasterKolInvoiceApplyCandidates([]);
      setMasterKolInvoiceApplyToOthers(false);
      return;
    }
    setMasterKolInvoiceNotice(null);
    setMasterKolInvoiceApplyToOthers(false);
    void fetch(`/api/kol-invoices?專案ID=${encodeURIComponent(pid)}`, { cache: "no-store" })
      .then(safeResJson)
      .then((res) => {
        const inv = (res as {
          invoice?: {
            KOL發票號碼?: string;
            KOL發票日期?: string;
            KOL發票金額?: string;
            KOL發票備註?: string;
          } | null;
        }).invoice;
        setMasterKolInvoiceForm({
          KOL發票號碼: String(inv?.KOL發票號碼 ?? "").trim(),
          KOL發票日期: String(inv?.KOL發票日期 ?? "").trim().slice(0, 10),
          KOL發票金額: String(inv?.KOL發票金額 ?? "").trim(),
          KOL發票備註: String(inv?.KOL發票備註 ?? "").trim(),
        });
      })
      .catch(() => {
        setMasterKolInvoiceForm({ KOL發票號碼: "", KOL發票日期: "", KOL發票金額: "", KOL發票備註: "" });
      });

    const kolName = String(selectedMaster?.KOL名稱 ?? "").trim();
    if (!kolName) {
      setMasterKolInvoiceApplyCandidates([]);
      return;
    }
    const siblings = masterList.filter(
      (m) =>
        String(m.專案ID ?? "").trim() !== pid &&
        String(m.KOL名稱 ?? "").trim() === kolName
    );
    if (siblings.length === 0) {
      setMasterKolInvoiceApplyCandidates([]);
      return;
    }
    const siblingIds = siblings.map((m) => String(m.專案ID ?? "").trim()).filter(Boolean);
    void fetch(`/api/kol-invoices?專案IDs=${encodeURIComponent(siblingIds.join(","))}`, { cache: "no-store" })
      .then(safeResJson)
      .then((res) => {
        const rows = (res as {
          ok?: boolean;
          invoices?: Array<{ 專案ID?: string; invoice?: { KOL發票號碼?: string | null } | null }>;
        }).invoices;
        const emptyIds = new Set(
          (Array.isArray(rows) ? rows : [])
            .filter((r) => !String(r.invoice?.KOL發票號碼 ?? "").trim())
            .map((r) => String(r.專案ID ?? "").trim())
            .filter(Boolean)
        );
        setMasterKolInvoiceApplyCandidates(
          siblings
            .filter((m) => emptyIds.has(String(m.專案ID ?? "").trim()))
            .map((m) => ({
              專案ID: String(m.專案ID ?? "").trim(),
              專案名稱: String(m.專案名稱 ?? "").trim() || String(m.專案ID ?? "").trim(),
            }))
        );
      })
      .catch(() => setMasterKolInvoiceApplyCandidates([]));
  }, [selectedMaster?.專案ID, selectedMaster?.KOL名稱, masterList]);

  useEffect(() => {
    if (tasksSectionViewMode !== "byAssignee") setWorkloadDrill(null);
  }, [tasksSectionViewMode]);

  useEffect(() => {
    if (tasksLifecycleTab === "completed" && tasksSectionViewMode === "byAssignee") {
      setTasksSectionViewMode("list");
    }
  }, [tasksLifecycleTab, tasksSectionViewMode]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (showEditPartner) {
        setShowEditPartner(false);
        setPartnerEditError(null);
        setEditingPartnerSource(null);
      } else if (showCreatePartner) {
        setShowCreatePartner(false);
        setCreatePartnerError(null);
      } else if (showChangePassword) {
        setShowChangePassword(false);
        setChangePasswordError(null);
        setChangePasswordMessage(null);
        setChangePasswordForm({ currentPassword: "", newPassword: "", confirmPassword: "" });
      } else if (selectedTask) {
        setSelectedTask(null);
        setSaveTaskError(null);
      } else if (selectedMaster) {
        if (showDeleteMasterConfirm) {
          setShowDeleteMasterConfirm(false);
          return;
        }
        setSelectedMaster(null);
        setIsEditingMaster(false);
        setSaveMasterError(null);
        setShowDeleteMasterConfirm(false);
      } else if (workloadDrill) {
        setWorkloadDrill(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    selectedMaster,
    selectedTask,
    showDeleteMasterConfirm,
    showChangePassword,
    workloadDrill,
    showEditPartner,
    showCreatePartner,
  ]);

  const refreshDashboardData = useCallback(
    async (
      targets: Array<"users" | "master" | "tasks" | "partners" | "myVisibility" | "visibilityRules" | "systemConfig" | "invoices" | "finance" | "payout" | "payments" | "paymentSubmissions"> = [
        "users", "master", "tasks", "partners", "myVisibility", "visibilityRules", "systemConfig", "invoices", "finance", "payout", "payments",
      ]
    ) => {
      const need = new Set(targets);
      const reqs: Promise<unknown>[] = [];
      if (need.has("users")) {
        reqs.push(
          fetch("/api/users", { cache: "no-store" })
            .then(safeResJson)
            .then((res) => {
              if (!(res as { ok?: boolean }).ok) return;
              setUsers(((res as { users?: User[] }).users) ?? []);
            })
        );
      }
      if (need.has("master")) {
        reqs.push(
          fetch("/api/master", { cache: "no-store" })
            .then(safeResJson)
            .then((res) => {
              if (!(res as { ok?: boolean }).ok) return;
              setMasterList(((res as { list?: MasterRow[] }).list) ?? []);
            })
        );
      }
      if (need.has("tasks")) {
        reqs.push(
          fetch("/api/tasks", { cache: "no-store" })
            .then(safeResJson)
            .then((res) => {
              if (!(res as { ok?: boolean }).ok) return;
              setTasks(((res as { tasks?: TaskRow[] }).tasks) ?? []);
            })
        );
      }
      if (need.has("partners")) {
        reqs.push(
          fetch("/api/partners", { cache: "no-store" })
            .then(safeResJson)
            .then((res) => {
              if (!(res as { ok?: boolean }).ok) return;
              const ptVal = res as { partners?: PartnerRow[]; partnersError?: string };
              setPartners(ptVal.partners ?? []);
              setPartnersLoadError(ptVal.partnersError ?? null);
            })
        );
      }
      if (need.has("myVisibility")) {
        reqs.push(
          fetch("/api/user-visibility/me", { cache: "no-store" })
            .then(safeResJson)
            .then((res) => {
              if (!(res as { ok?: boolean }).ok) return;
              const v = res as { tables?: string[]; columns?: Record<string, string[]>; overview_kpis?: string[] | null };
              setMyVisibility({
                tables: v.tables ?? [],
                columns: v.columns ?? {},
                overview_kpis: v.overview_kpis !== undefined ? v.overview_kpis : null,
              });
            })
        );
      }
      if (need.has("visibilityRules")) {
        reqs.push(
          fetch("/api/visibility-rules", { cache: "no-store" })
            .then(safeResJson)
            .then((res) => {
              if (!(res as { ok?: boolean }).ok) return;
              setVisibilityRules(((res as { rules?: Record<string, string[]> }).rules) ?? {});
            })
        );
      }
      if (need.has("systemConfig")) {
        reqs.push(
          fetch("/api/system-config", { cache: "no-store" })
            .then(safeResJson)
            .then((res) => {
              if (!(res as { ok?: boolean }).ok) return;
              const c = (res as {
                config?: {
                  master_payout_defaults: Record<string, string>;
                  project_types: string[];
                  project_status_options?: string[];
                  project_expense_type_options?: string[];
                  task_type_options?: string[];
                  role_visibility: Record<string, { sections: string[] }>;
                  roles?: string[];
                  payout_dedupe_rules?: PayoutDedupeRulesByMode;
                  overview_kpi_by_role?: Record<string, string[]>;
                };
              }).config;
              if (c) setSystemConfig(c);
            })
        );
      }
      if (need.has("invoices") || need.has("finance")) {
        reqs.push(
          fetch("/api/invoices", { cache: "no-store" })
            .then(safeResJson)
            .then((res) => {
              if (!(res as { ok?: boolean }).ok) return;
              const loaded = sortInvoicesByInvoiceNumber(((res as { invoices?: InvoiceRow[] }).invoices) ?? []);
              setInvoiceLedgerSnapshot(buildInvoiceLedgerSnapshot(loaded));
              setInvoices(loaded);
            })
        );
      }
      if (need.has("finance")) {
        reqs.push(
          fetch("/api/finance", { cache: "no-store" })
            .then(safeResJson)
            .then((res) => {
              if (!(res as { ok?: boolean }).ok) return;
              setFinance(((res as { finance?: FinanceRow[] }).finance) ?? []);
            })
        );
      }
      if (need.has("payments") || need.has("finance")) {
        reqs.push(
          fetch("/api/finance-payments", { cache: "no-store" })
            .then(safeResJson)
            .then((res) => {
              if (!(res as { ok?: boolean }).ok) return;
              setPaymentRecords(((res as { payments?: PaymentRecordRow[] }).payments) ?? []);
            })
        );
      }
      if (need.has("payout")) {
        reqs.push(
          fetch("/api/payout", { cache: "no-store" })
            .then(safeResJson)
            .then((res) => {
              if (!(res as { ok?: boolean }).ok) return;
              const data = res as { list?: PayoutRow[]; payoutResyncQueued?: boolean };
              setPayoutList(data.list ?? []);
              if (data.payoutResyncQueued) {
                setPayoutResyncNotice("分潤金額正在依「專案營收」背景重算，約十秒後會自動更新…");
                window.setTimeout(() => {
                  void refreshDashboardData(["payout", "finance"]);
                  setPayoutResyncNotice(null);
                }, 10000);
              }
            })
        );
      }
      if (need.has("paymentSubmissions")) {
        reqs.push(
          fetch("/api/payment-submissions", { cache: "no-store" })
            .then(safeResJson)
            .then((res) => {
              if (!(res as { ok?: boolean }).ok) return;
              setPaymentSubmissions(((res as { submissions?: PaymentSubmissionWithProject[] }).submissions) ?? []);
            })
        );
      }
      await Promise.allSettled(reqs);
    },
    []
  );

  useEffect(() => {
    if (activeSection !== "finance" || financeSubTab !== "collectionSubmissions") return;
    void refreshDashboardData(["paymentSubmissions"]);
  }, [activeSection, financeSubTab, refreshDashboardData]);

  const runMasterTaskTemplatesNow = useCallback(async () => {
    setMasterTaskTemplatesRunning(true);
    setMasterTaskTemplatesError(null);
    try {
      const res = await fetch("/api/master/task-templates/run", { method: "POST", cache: "no-store" });
      const data = (await safeResJson(res)) as {
        ok?: boolean;
        error?: string;
        created?: number;
        skipped?: number;
        errors?: string[];
      };
      if (!res.ok || !data.ok) {
        setMasterTaskTemplatesError(data.error ?? "執行排程失敗");
        return;
      }
      const pid = String(selectedMaster?.專案ID ?? "").trim();
      if (pid) await loadMasterTaskTemplates(pid);
      await refreshDashboardData(["tasks"]);
      const errHint = data.errors?.length ? `（${data.errors[0]}）` : "";
      setMasterTaskTemplatesError(
        data.created
          ? `已建立 ${data.created} 筆任務${errHint}`
          : `本次未建立新任務（略過 ${data.skipped ?? 0} 筆）${errHint}`
      );
    } catch (e) {
      setMasterTaskTemplatesError(e instanceof Error ? e.message : "執行排程失敗");
    } finally {
      setMasterTaskTemplatesRunning(false);
    }
  }, [loadMasterTaskTemplates, refreshDashboardData, selectedMaster?.專案ID]);

  useLayoutEffect(() => {
    invoicesRef.current = invoices;
  }, [invoices]);

  /** 發票清冊：寫回 DB（整列一併更新） */
  const persistInvoiceRowById = useCallback(
    async (id: string) => {
      if (!id || invoiceBatchSaving) return;
      if (invoiceSaveInflightRef.current.has(id)) {
        invoiceSavePendingRef.current.add(id);
        return;
      }
      const row = invoicesRef.current.find((r) => r.id === id);
      if (!row?.id) return;
      invoiceSaveInflightRef.current.add(id);
      setInvoiceEditSavingId(id);
      setInvoiceEditError(null);
      setInvoiceAmountMismatchNotice(null);
      try {
        const res = await fetch("/api/invoices", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: row.id, ...invoiceRowToInsertInput(row) }),
        });
        const data = (await safeResJson(res)) as { ok?: boolean; error?: string; invoice?: InvoiceRow };
        if (!res.ok || data.ok === false) {
          setInvoiceEditError(String(data.error ?? "儲存失敗"));
          return;
        }
        const saved = data.invoice ? { ...row, ...data.invoice } : row;
        if (data.invoice) {
          const savedId = String(data.invoice.id ?? id);
          setInvoiceLedgerSnapshot((prev) => ({
            ...prev,
            [savedId]: String(data.invoice!.廠商付款日期 ?? ""),
          }));
          setInvoices((prev) =>
            sortInvoicesByInvoiceNumber(prev.map((r) => (r.id === id ? { ...r, ...data.invoice } : r)))
          );
        }
        setInvoiceDirtyIds((prev) => prev.filter((dirtyId) => dirtyId !== id));
        const mismatch = getInvoiceAmountMismatch(saved, masterUntaxedByProjectId);
        if (mismatch) {
          setInvoiceAmountMismatchNotice(
            formatInvoiceAmountMismatchNotice(mismatch, saved.發票號碼)
          );
        }
        await refreshDashboardData(["finance", "payout"]);
      } catch (e) {
        setInvoiceEditError(e instanceof Error ? e.message : "儲存失敗");
      } finally {
        invoiceSaveInflightRef.current.delete(id);
        setInvoiceEditSavingId((cur) => (cur === id ? null : cur));
        if (invoiceSavePendingRef.current.has(id)) {
          invoiceSavePendingRef.current.delete(id);
          queueMicrotask(() => {
            void persistInvoiceRowById(id);
          });
        }
      }
    },
    [invoiceBatchSaving, masterUntaxedByProjectId, refreshDashboardData]
  );

  /** 發票清冊：勾選列批次存檔（只寫有未存檔變更的；失敗不中斷其餘） */
  const persistSelectedDirtyInvoices = useCallback(async () => {
    const ids = selectedInvoiceIds.filter((id) => id.trim() !== "" && invoiceDirtyIds.includes(id));
    if (ids.length === 0) {
      setInvoiceEditError("勾選的發票沒有未存檔變更，請先編輯後再批次存檔");
      return;
    }
    if (invoiceBatchSaving) return;
    setInvoiceBatchSaving(true);
    setInvoiceEditError(null);
    setInvoiceAmountMismatchNotice(null);
    const errors: string[] = [];
    const mismatchNotices: string[] = [];
    const savedIds: string[] = [];
    const snapshotPatch: Record<string, string> = {};
    const invoicePatch = new Map<string, InvoiceRow>();
    try {
      for (const id of ids) {
        const row = invoicesRef.current.find((r) => r.id === id);
        if (!row?.id) continue;
        if (invoiceSaveInflightRef.current.has(id)) {
          errors.push(`${String(row.發票號碼 ?? id).trim() || id}（忙碌中）`);
          continue;
        }
        invoiceSaveInflightRef.current.add(id);
        setInvoiceEditSavingId(id);
        try {
          const res = await fetch("/api/invoices", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: row.id, ...invoiceRowToInsertInput(row) }),
          });
          const data = (await safeResJson(res)) as { ok?: boolean; error?: string; invoice?: InvoiceRow };
          if (!res.ok || data.ok === false) {
            errors.push(`${String(row.發票號碼 ?? id).trim() || id}：${String(data.error ?? "儲存失敗")}`);
            continue;
          }
          const saved = data.invoice ? { ...row, ...data.invoice } : row;
          if (data.invoice) {
            const savedId = String(data.invoice.id ?? id);
            snapshotPatch[savedId] = String(data.invoice.廠商付款日期 ?? "");
            invoicePatch.set(id, data.invoice);
          }
          savedIds.push(id);
          const mismatch = getInvoiceAmountMismatch(saved, masterUntaxedByProjectId);
          if (mismatch) {
            mismatchNotices.push(formatInvoiceAmountMismatchNotice(mismatch, saved.發票號碼));
          }
        } catch (e) {
          errors.push(
            `${String(row.發票號碼 ?? id).trim() || id}：${e instanceof Error ? e.message : "儲存失敗"}`
          );
        } finally {
          invoiceSaveInflightRef.current.delete(id);
        }
      }
      if (invoicePatch.size > 0) {
        setInvoices((prev) =>
          sortInvoicesByInvoiceNumber(
            prev.map((r) => {
              if (!r.id || !invoicePatch.has(r.id)) return r;
              return { ...r, ...invoicePatch.get(r.id)! };
            })
          )
        );
      }
      if (Object.keys(snapshotPatch).length > 0) {
        setInvoiceLedgerSnapshot((prev) => ({ ...prev, ...snapshotPatch }));
      }
      if (savedIds.length > 0) {
        const savedSet = new Set(savedIds);
        setInvoiceDirtyIds((prev) => prev.filter((dirtyId) => !savedSet.has(dirtyId)));
        await refreshDashboardData(["finance", "payout"]);
      }
      if (errors.length > 0) {
        const preview = errors.slice(0, 3).join("；");
        setInvoiceEditError(
          `批次存檔：成功 ${savedIds.length} 筆，失敗 ${errors.length} 筆。${preview}${errors.length > 3 ? "…" : ""}`
        );
      }
      if (mismatchNotices.length > 0) {
        setInvoiceAmountMismatchNotice(mismatchNotices.slice(0, 2).join("\n"));
      }
    } finally {
      setInvoiceEditSavingId(null);
      setInvoiceBatchSaving(false);
    }
  }, [
    selectedInvoiceIds,
    invoiceDirtyIds,
    invoiceBatchSaving,
    masterUntaxedByProjectId,
    refreshDashboardData,
  ]);

  /** 手動刷新：只對尚未完成的字軌發票打光貿；平常不主動查。 */
  const refreshAmegoInvoiceStatuses = useCallback(async () => {
    if (refreshingAmegoStatus) return;
    setRefreshingAmegoStatus(true);
    setAmegoStatusRefreshMessage(null);
    setInvoiceEditError(null);
    try {
      const res = await fetch("/api/invoices/amego/status/refresh", {
        method: "POST",
        credentials: "include",
      });
      const data = (await safeResJson(res)) as {
        ok?: boolean;
        error?: string;
        checked?: number;
        updatedCount?: number;
        invoices?: InvoiceRow[];
      };
      if (!res.ok || data.ok === false) {
        setInvoiceEditError(String(data.error ?? "刷新光貿狀態失敗"));
        return;
      }
      const byId = new Map((data.invoices ?? []).filter((row) => row.id).map((row) => [String(row.id), row]));
      if (byId.size > 0) {
        setInvoices((prev) =>
          sortInvoicesByInvoiceNumber(
            prev.map((row) => (row.id && byId.has(row.id) ? { ...row, ...byId.get(row.id) } : row))
          )
        );
      }
      const checked = Number(data.checked ?? 0);
      const updatedCount = Number(data.updatedCount ?? 0);
      setAmegoStatusRefreshMessage(
        checked === 0
          ? "沒有需要查詢的發票（皆已完成／作廢，或非字軌號碼）"
          : `已查詢 ${checked} 張，更新 ${updatedCount} 張`
      );
    } catch (e) {
      setInvoiceEditError(e instanceof Error ? e.message : "刷新光貿狀態失敗");
    } finally {
      setRefreshingAmegoStatus(false);
    }
  }, [refreshingAmegoStatus]);

  /** 作廢鈕按下才查光貿一次；可作廢再開彈窗，否則只顯示原因。不輪詢。 */
  const beginVoidInvoice = useCallback(async (invoiceNumber: string) => {
    const number = String(invoiceNumber ?? "").trim().toUpperCase();
    if (!number || checkingVoidStatusNumber) return;
    setCheckingVoidStatusNumber(number);
    setInvoiceEditError(null);
    try {
      const res = await fetch("/api/invoices/amego/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ invoiceNumber: number }),
      });
      const data = (await safeResJson(res)) as {
        ok?: boolean;
        error?: string;
        canVoid?: boolean;
        blockReason?: string | null;
        statusLabel?: string;
        typeLabel?: string;
      };
      if (!res.ok || data.ok === false) {
        setInvoiceEditError(String(data.error ?? "查詢光貿狀態失敗"));
        return;
      }
      if (!data.canVoid) {
        setInvoiceEditError(String(data.blockReason ?? "目前無法作廢"));
        return;
      }
      setVoidInvoiceTarget({
        number,
        statusLabel: String(data.statusLabel ?? "完成"),
        typeLabel: String(data.typeLabel ?? "發票開立"),
      });
    } catch (e) {
      setInvoiceEditError(e instanceof Error ? e.message : "查詢光貿狀態失敗");
    } finally {
      setCheckingVoidStatusNumber(null);
    }
  }, [checkingVoidStatusNumber]);

  const voidInvoiceOnAmego = useCallback(
    async (reason: string) => {
      const number = String(voidInvoiceTarget?.number ?? "").trim();
      const why = reason.trim();
      if (!number || !why || voidingInvoice) return;
      setVoidingInvoice(true);
      setInvoiceEditError(null);
      try {
        const res = await fetch("/api/invoices/amego/void", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ invoiceNumber: number, reason: why }),
        });
        const data = (await safeResJson(res)) as {
          ok?: boolean;
          error?: string;
          invoices?: InvoiceRow[];
        };
        const byId = new Map((data.invoices ?? []).filter((row) => row.id).map((row) => [String(row.id), row]));
        if (byId.size > 0) {
          setInvoices((prev) =>
            sortInvoicesByInvoiceNumber(prev.map((row) => (row.id && byId.has(row.id) ? { ...row, ...byId.get(row.id) } : row)))
          );
        }
        if (!res.ok || data.ok === false) {
          setInvoiceEditError(String(data.error ?? "作廢失敗"));
          setVoidInvoiceTarget(null);
          return;
        }
        setAmegoStatusRefreshMessage("作廢已送出，目前為作廢處理中。按「刷新光貿狀態」才會再向光貿確認。");
        setVoidInvoiceTarget(null);
      } catch (e) {
        setInvoiceEditError(e instanceof Error ? e.message : "作廢失敗");
      } finally {
        setVoidingInvoice(false);
      }
    },
    [voidInvoiceTarget, voidingInvoice]
  );

  /** 同一張發票再綁另一專案（新增一列；金額依該專案總金額未稅×1.05） */
  const bindInvoiceToAnotherProject = useCallback(
    async (sourceId: string, projectId: string) => {
      const pid = String(projectId ?? "").trim();
      if (!sourceId || !pid) return;
      const source = invoicesRef.current.find((r) => r.id === sourceId);
      if (!source) return;
      const invoiceNo = String(source.發票號碼 ?? "").trim();
      const already = invoicesRef.current.some(
        (r) =>
          String(r.發票號碼 ?? "").trim() === invoiceNo &&
          String(r.專案ID ?? "").trim() === pid
      );
      if (already) {
        setInvoiceEditError("此發票號碼已對應該專案");
        setInvoiceBindExtraId(null);
        return;
      }
      setBindingInvoiceExtra(true);
      setInvoiceEditError(null);
      try {
        const master = masterList.find((m) => String(m.專案ID ?? "").trim() === pid);
        const untaxed = master ? masterRowUntaxedTotal(master) : 0;
        const fromProject = projectUntaxedToInvoiceTaxIncluded(untaxed);
        const payload = {
          ...invoiceRowToInsertInput(source),
          專案ID: pid,
          發票金額含稅: fromProject || (source.發票金額含稅 ?? ""),
          備註: (() => {
            const note = String(source.備註 ?? "").trim();
            if (!fromProject) return note;
            const tag = `依專案總金額未稅 ${untaxed} ×1.05`;
            return note.includes("依專案總金額未稅") ? note : note ? `${note}；${tag}` : tag;
          })(),
        };
        const res = await fetch("/api/invoices", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ invoices: [payload] }),
        });
        const data = (await safeResJson(res)) as { ok?: boolean; error?: string; invoices?: InvoiceRow[] };
        if (!res.ok || !data.ok) {
          setInvoiceEditError(data.error ?? "再綁專案失敗");
          return;
        }
        if (data.invoices?.length) {
          setInvoiceLedgerSnapshot((prev) => ({ ...prev, ...buildInvoiceLedgerSnapshot(data.invoices!) }));
          setInvoices((prev) => sortInvoicesByInvoiceNumber([...data.invoices!, ...prev]));
        } else {
          await refreshDashboardData(["invoices", "finance"]);
        }
        setInvoiceBindExtraId(null);
        await refreshDashboardData(["finance", "payout"]);
      } catch (e) {
        setInvoiceEditError(e instanceof Error ? e.message : "再綁專案失敗");
      } finally {
        setBindingInvoiceExtra(false);
      }
    },
    [masterList, refreshDashboardData]
  );

  /** 郵件深連結：?project=專案ID&task=任務ID → 開啟專案詳情與任務；?section=finance|schedule&financeSubTab=… */
  useEffect(() => {
    if (typeof window === "undefined") return;
    const sp = new URLSearchParams(window.location.search);
    const project = sp.get("project")?.trim();
    const task = sp.get("task")?.trim();
    if (project || task) {
      pendingDeepLinkRef.current = { project: project || undefined, task: task || undefined };
    }
    const section = sp.get("section")?.trim();
    const finSub = sp.get("financeSubTab")?.trim();
    if (section === "schedule") {
      setActiveSection("schedule");
    } else if (section === "finance") {
      setActiveSection("finance");
      if (
        finSub === "invoices" ||
        finSub === "invoiceReview" ||
        finSub === "byProject" ||
        finSub === "payments" ||
        finSub === "collectionSubmissions" ||
        finSub === "kolRemittance" ||
        finSub === "kolPortalView" ||
        finSub === "employeePayout"
      ) {
        setFinanceSubTab(finSub);
      }
    }
  }, []);

  useEffect(() => {
    if (!me || loading) return;
    const pending = pendingDeepLinkRef.current;
    if (!pending) return;

    const projectId = pending.project?.trim();
    const taskId = pending.task?.trim();
    let opened = false;

    if (projectId && masterList.length > 0) {
      const master = masterList.find((m) => String(m.專案ID ?? "").trim() === projectId);
      if (master) {
        setActiveSection("master");
        setSelectedMaster(master);
        setExpandedProjectId(String(master.專案ID ?? "").trim());
        opened = true;
      }
    }

    if (taskId && tasks.length > 0) {
      const task = tasks.find((t) => String(t.任務ID ?? "").trim() === taskId);
      if (task) {
        setSelectedTask(task);
        opened = true;
        if (!projectId) setActiveSection("tasks");
      }
    }

    const masterReady = !projectId || masterList.some((m) => String(m.專案ID ?? "").trim() === projectId);
    const taskReady = !taskId || tasks.some((t) => String(t.任務ID ?? "").trim() === taskId);
    if (!masterReady || !taskReady) return;

    pendingDeepLinkRef.current = null;
    if (opened) {
      window.history.replaceState({}, "", "/dashboard");
    }
  }, [me, loading, masterList, tasks]);

  /** 進入財務：從發票清冊 backfill 廠商付款日至依專案／分潤表 */
  useEffect(() => {
    if (activeSection !== "finance") return;
    if (financeVendorSyncDoneRef.current) return;
    financeVendorSyncDoneRef.current = true;
    void (async () => {
      try {
        const res = await fetch("/api/finance", { method: "POST" });
        const data = (await safeResJson(res)) as { ok?: boolean; error?: string };
        if (!res.ok || data.ok === false) return;
        await refreshDashboardData(["finance", "payout"]);
      } catch {
        /* 同步失敗不阻擋瀏覽 */
      }
    })();
  }, [activeSection, refreshDashboardData]);

  /** 依發票已入帳日，補寫分潤表「廠商付款日期」（修復財務已同步但分潤漏寫） */
  const resyncFinanceVendorFromInvoices = useCallback(async () => {
    setFinanceVendorResyncing(true);
    setFinanceVendorResyncMessage(null);
    setFinancePayoutEditError(null);
    try {
      const res = await fetch("/api/finance", { method: "POST", cache: "no-store" });
      const data = (await safeResJson(res)) as {
        ok?: boolean;
        error?: string;
        updated?: number;
        scanned?: number;
        skippedLongTerm?: number;
      };
      if (!res.ok || !data.ok) {
        setFinanceVendorResyncMessage(data.error ?? "同步失敗");
        return;
      }
      await refreshDashboardData(["finance", "payout"]);
      setFinanceVendorResyncMessage(
        `已依發票入帳日補同步分潤表（掃描 ${data.scanned ?? 0} 個專案，更新財務 ${data.updated ?? 0} 筆）`
      );
    } catch (e) {
      setFinanceVendorResyncMessage(e instanceof Error ? e.message : "同步失敗");
    } finally {
      setFinanceVendorResyncing(false);
    }
  }, [refreshDashboardData]);

  /** 依大總表「專案營收」重算全部分潤金額 */
  const resyncAllPayoutAmounts = useCallback(async () => {
    setPayoutResyncing(true);
    setPayoutResyncNotice(null);
    try {
      const res = await fetch("/api/payout/sync-all", { method: "POST", cache: "no-store" });
      const data = (await safeResJson(res)) as { ok?: boolean; error?: string; queued?: boolean };
      if (!res.ok || !data.ok) {
        setPayoutResyncNotice(data.error ?? "重算失敗");
        return;
      }
      setPayoutResyncNotice("已開始重算全部分潤金額（依專案營收 × 成數），約十秒後自動更新…");
      window.setTimeout(() => {
        void refreshDashboardData(["payout", "finance"]);
        setPayoutResyncNotice(null);
      }, 10000);
    } catch (e) {
      setPayoutResyncNotice(e instanceof Error ? e.message : "重算失敗");
    } finally {
      setPayoutResyncing(false);
    }
  }, [refreshDashboardData]);

  const submitMyPayoutClaim = useCallback(
    async (action: "claim" | "withdraw", ids: string[]) => {
      if (!canMutate || ids.length === 0) return;
      setPayoutClaiming(true);
      setPayoutClaimNotice(null);
      try {
        const res = await fetch("/api/payout/claim", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          body: JSON.stringify({ ids, action }),
        });
        const data = (await safeResJson(res)) as { ok?: boolean; error?: string; updated?: number };
        if (!res.ok || !data.ok) {
          setPayoutClaimNotice(data.error ?? "提領失敗");
          return;
        }
        if (action === "claim") setSelectedPayoutClaimIds([]);
        else setSelectedPayoutWithdrawIds([]);
        await refreshDashboardData(["payout"]);
        setPayoutClaimNotice(
          action === "claim"
            ? `已提出提領 ${data.updated ?? 0} 筆，等公司匯款`
            : `已撤回 ${data.updated ?? 0} 筆提領申請`
        );
      } catch (e) {
        setPayoutClaimNotice(e instanceof Error ? e.message : "提領失敗");
      } finally {
        setPayoutClaiming(false);
      }
    },
    [canMutate, refreshDashboardData]
  );

  const deleteInvoicesByIdList = useCallback(
    async (ids: string[]) => {
      const cleanIds = [...new Set(ids.map((id) => String(id ?? "").trim()).filter(Boolean))];
      if (cleanIds.length === 0) return;
      const label = cleanIds.length === 1 ? "這筆發票" : `已選取的 ${cleanIds.length} 筆發票`;
      if (!window.confirm(`確定要刪除${label}？此操作無法復原。`)) return;
      setInvoiceEditError(null);
      setDeletingInvoiceIds((prev) => [...new Set([...prev, ...cleanIds])]);
      try {
        const res = await fetch("/api/invoices", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: cleanIds }),
        });
        const data = (await safeResJson(res)) as { ok?: boolean; error?: string; count?: number };
        if (!res.ok || data.ok === false) {
          setInvoiceEditError(String(data.error ?? "刪除失敗"));
          return;
        }
        const deletedSet = new Set(cleanIds);
        setInvoiceLedgerSnapshot((prev) => {
          const next = { ...prev };
          for (const delId of cleanIds) delete next[delId];
          return next;
        });
        setInvoices((prev) => sortInvoicesByInvoiceNumber(prev.filter((inv) => !inv.id || !deletedSet.has(inv.id))));
        setSelectedInvoiceIds((prev) => prev.filter((id) => !deletedSet.has(id)));
        setInvoiceDirtyIds((prev) => prev.filter((id) => !deletedSet.has(id)));
        await refreshDashboardData(["finance", "payout"]);
      } catch (e) {
        setInvoiceEditError(e instanceof Error ? e.message : "刪除失敗");
      } finally {
        const done = new Set(cleanIds);
        setDeletingInvoiceIds((prev) => prev.filter((id) => !done.has(id)));
      }
    },
    [refreshDashboardData]
  );

  /** 發票清冊：勾選列匯出 Excel（UTF-8 CSV） */
  const exportSelectedInvoicesExcel = useCallback(() => {
    if (selectedInvoiceIds.length === 0) return;
    const selected = invoicesSortedForDisplay.filter(
      (inv) => typeof inv.id === "string" && inv.id.trim() !== "" && selectedInvoiceIdSet.has(inv.id)
    );
    if (selected.length === 0) {
      setInvoiceEditError("目前勾選的發票不在此篩選結果中，請重新勾選後再匯出");
      return;
    }
    setInvoiceEditError(null);
    const headers = [
      "專案ID",
      "專案名稱",
      "發票號碼",
      "發票日期",
      "收款對象",
      "發票金額含稅",
      "廠商預計付款日",
      "廠商實際付款日（入帳）",
      "備註",
    ];
    const rows = selected.map((inv) => {
      const pid = String(inv.專案ID ?? "").trim();
      const projectName = pid
        ? String(masterByProjectId.get(pid)?.專案名稱 ?? "").trim()
        : "";
      return [
        pid,
        projectName,
        String(inv.發票號碼 ?? "").trim(),
        String(inv.發票日期 ?? "").trim(),
        String(inv.收款對象 ?? "").trim(),
        String(inv.發票金額含稅 ?? "").trim(),
        String(inv.廠商預計付款日 ?? "").trim(),
        String(inv.廠商付款日期 ?? "").trim(),
        String(inv.備註 ?? "").trim(),
      ];
    });
    downloadTableAsExcelCsv({
      filenameBase: `發票清冊_${selected.length}筆`,
      headers,
      rows,
    });
  }, [
    selectedInvoiceIds.length,
    invoicesSortedForDisplay,
    selectedInvoiceIdSet,
    masterByProjectId,
  ]);

  useLayoutEffect(() => {
    paymentRecordsRef.current = paymentRecords;
  }, [paymentRecords]);

  /** 付款記錄：輸入時只更新畫面，離開欄位才寫回 DB */
  const persistPaymentRecordById = useCallback(
    async (id: string) => {
      if (!id) return;
      if (paymentSaveInflightRef.current.has(id)) {
        paymentSavePendingRef.current.add(id);
        return;
      }
      const row = paymentRecordsRef.current.find((r) => r.id === id);
      if (!row?.id) return;
      paymentSaveInflightRef.current.add(id);
      setPaymentEditSavingId(id);
      setPaymentEditError(null);
      try {
        const res = await fetch("/api/finance-payments", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: row.id, ...paymentRecordRowToInput(row) }),
        });
        const data = (await safeResJson(res)) as { ok?: boolean; error?: string; payment?: PaymentRecordRow };
        if (!res.ok || data.ok === false) {
          setPaymentEditError(String(data.error ?? "儲存失敗"));
          return;
        }
        if (data.payment) {
          setPaymentRecords((prev) => prev.map((r) => (r.id === id ? { ...r, ...data.payment } : r)));
        }
        setPaymentDirtyIds((prev) => prev.filter((dirtyId) => dirtyId !== id));
      } catch (e) {
        setPaymentEditError(e instanceof Error ? e.message : "儲存失敗");
      } finally {
        paymentSaveInflightRef.current.delete(id);
        setPaymentEditSavingId((cur) => (cur === id ? null : cur));
        if (paymentSavePendingRef.current.has(id)) {
          paymentSavePendingRef.current.delete(id);
          queueMicrotask(() => {
            void persistPaymentRecordById(id);
          });
        }
      }
    },
    []
  );

  useLayoutEffect(() => {
    financeRef.current = finance;
  }, [finance]);

  /** 財務依專案：僅「廠商付款日期」「員工分潤日期」寫回 DB（不重打 GET，避免整表 reload 覆蓋本地狀態） */
  const persistFinanceRowBy專案ID = useCallback(async (專案IDKey: string) => {
    if (!專案IDKey) return;
    if (financeSaveInflightRef.current.has(專案IDKey)) {
      financeSavePendingRef.current.add(專案IDKey);
      return;
    }
    const row = financeRef.current.find((r) => String(r.專案ID ?? "").trim() === 專案IDKey);
    if (!row || !String(row.專案ID ?? "").trim()) return;
    financeSaveInflightRef.current.add(專案IDKey);
    setFinanceEditSaving專案ID(專案IDKey);
    setFinanceEditError(null);
    try {
      const res = await fetch("/api/finance", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ 專案ID: row.專案ID, ...financeRowToUpdatePayload(row) }),
      });
      const data = (await safeResJson(res)) as { ok?: boolean; error?: string; finance?: FinanceRow };
      if (!res.ok || data.ok === false) {
        setFinanceEditError(String(data.error ?? "儲存失敗"));
        return;
      }
      if (data.finance) {
        setFinance((prev) =>
          prev.map((r) =>
            String(r.專案ID ?? "").trim() === 專案IDKey
              ? { ...r, ...data.finance, 專案名稱: r.專案名稱 ?? data.finance?.專案名稱 }
              : r
          )
        );
      }
      await refreshDashboardData(["payout"]);
    } catch (e) {
      setFinanceEditError(e instanceof Error ? e.message : "儲存失敗");
    } finally {
      financeSaveInflightRef.current.delete(專案IDKey);
      setFinanceEditSaving專案ID((cur) => (cur === 專案IDKey ? null : cur));
      if (financeSavePendingRef.current.has(專案IDKey)) {
        financeSavePendingRef.current.delete(專案IDKey);
        queueMicrotask(() => {
          void persistFinanceRowBy專案ID(專案IDKey);
        });
      }
    }
  }, [refreshDashboardData]);

  /** 財務「員工分潤付款」：勾選已付／取消（寫入分潤匯款日期，並同步專案員工分潤日期）；僅董事長 */
  const persistEmployeePayoutPaid = useCallback(
    async (row: PayoutRow, paid: boolean) => {
      if (me?.role !== "董事長") {
        setFinancePayoutEditError("僅董事長可標記員工分潤已付款");
        return;
      }
      const id = String(row.id ?? "").trim();
      if (!id) {
        setFinancePayoutEditError("此列缺少 id，無法更新");
        return;
      }
      setFinancePayoutSavingIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
      setFinancePayoutEditError(null);
      try {
        const res = await fetch("/api/payout", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(paid ? { id, markPaid: true } : { id, clearPaid: true }),
        });
        const data = (await safeResJson(res)) as { ok?: boolean; error?: string; payout?: PayoutRow };
        if (!res.ok || !data.ok || !data.payout) {
          setFinancePayoutEditError(String(data.error ?? "更新失敗"));
          return;
        }
        const updated = data.payout;
        setPayoutList((prev) => prev.map((r) => (String(r.id ?? "") === id ? { ...r, ...updated } : r)));
        await refreshDashboardData(["finance", "payout"]);
      } catch (e) {
        setFinancePayoutEditError(e instanceof Error ? e.message : "更新失敗");
      } finally {
        setFinancePayoutSavingIds((prev) => prev.filter((x) => x !== id));
      }
    },
    [me?.role, refreshDashboardData]
  );

  const markVisibleEmployeePayoutsPaid = useCallback(async () => {
    if (me?.role !== "董事長") {
      setFinancePayoutEditError("僅董事長可標記員工分潤已付款");
      return;
    }
    const picked = new Set(selectedFinancePayoutIds);
    const targets = searchedFinanceEmployeePayout.filter(
      (row) => picked.has(String(row.id ?? "").trim()) && !String(row.分潤匯款日期 ?? "").trim() && String(row.id ?? "").trim()
    );
    if (targets.length === 0 || financePayoutSavingIds.length > 0) return;
    const ids = targets.map((row) => String(row.id));
    setFinancePayoutSavingIds(ids);
    setFinancePayoutEditError(null);
    let failed = 0;
    try {
      for (const row of targets) {
        const id = String(row.id);
        const res = await fetch("/api/payout", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id, markPaid: true }),
        });
        const data = (await safeResJson(res)) as { ok?: boolean; error?: string; payout?: PayoutRow };
        if (!res.ok || !data.ok || !data.payout) {
          failed += 1;
          continue;
        }
        const updated = data.payout;
        setPayoutList((prev) => prev.map((item) => (String(item.id ?? "") === id ? { ...item, ...updated } : item)));
      }
      await refreshDashboardData(["finance", "payout"]);
      if (failed > 0) setFinancePayoutEditError(`${failed} 筆沒有標成已付`);
    } catch (e) {
      setFinancePayoutEditError(e instanceof Error ? e.message : "更新失敗");
    } finally {
      setFinancePayoutSavingIds([]);
      setSelectedFinancePayoutIds([]);
    }
  }, [financePayoutSavingIds.length, me?.role, refreshDashboardData, searchedFinanceEmployeePayout, selectedFinancePayoutIds]);

  const loadKolRemittanceList = useCallback(async (opts?: { preserveSelection?: boolean }) => {
    setKolRemittanceLoading(true);
    setKolRemittanceError(null);
    try {
      const res = await fetch("/api/kol-remittance", { cache: "no-store" });
      const data = (await safeResJson(res)) as {
        ok?: boolean;
        error?: string;
        items?: typeof kolRemittanceItems;
      };
      if (!res.ok || !data.ok) {
        setKolRemittanceError(data.error ?? "讀取 KOL 匯款清單失敗");
        return;
      }
      const items = Array.isArray(data.items) ? data.items : [];
      setKolRemittanceItems(items);
      setKolRemitDrafts((prev) => {
        const next: typeof kolRemitDrafts = opts?.preserveSelection ? { ...prev } : {};
        const pendingIds = new Set<string>();
        for (const row of items) {
          if (row.結帳狀態 !== "待匯款") continue;
          pendingIds.add(row.專案ID);
          if (!next[row.專案ID]) {
            next[row.專案ID] = {
              匯款日期: "",
              匯款金額:
                row.請款方式 === "勞務報酬"
                  ? row.實領金額 || row.給付總額 || row.KOL費用未稅 || ""
                  : row.KOL費用未稅 || "",
              付款對象: row.KOL名稱 || "",
              備註: "",
            };
          }
        }
        for (const pid of Object.keys(next)) {
          if (!pendingIds.has(pid)) delete next[pid];
        }
        return next;
      });
      if (!opts?.preserveSelection) {
        setSelectedKolRemitPids([]);
      } else {
        const pendingSet = new Set(
          items.filter((r) => r.結帳狀態 === "待匯款").map((r) => r.專案ID)
        );
        setSelectedKolRemitPids((prev) => prev.filter((id) => pendingSet.has(id)));
      }
    } catch (e) {
      setKolRemittanceError(e instanceof Error ? e.message : "讀取失敗");
    } finally {
      setKolRemittanceLoading(false);
    }
  }, []);

  const loadKolAdvanceCandidates = useCallback(async () => {
    if (!canRegisterKolAdvanceRemit) {
      setKolAdvanceCandidates([]);
      return;
    }
    setKolAdvanceCandidatesLoading(true);
    try {
      const res = await fetch("/api/kol-remittance?candidates=advance", { cache: "no-store" });
      const data = (await safeResJson(res)) as {
        ok?: boolean;
        error?: string;
        items?: typeof kolAdvanceCandidates;
      };
      if (!res.ok || !data.ok) {
        setKolRemittanceError(data.error ?? "讀取代墊候選失敗");
        return;
      }
      setKolAdvanceCandidates(Array.isArray(data.items) ? data.items : []);
    } catch (e) {
      setKolRemittanceError(e instanceof Error ? e.message : "讀取代墊候選失敗");
    } finally {
      setKolAdvanceCandidatesLoading(false);
    }
  }, [canRegisterKolAdvanceRemit]);

  const registerKolAdvanceRemittance = useCallback(async () => {
    const pid = kolAdvanceSelectedPid.trim();
    if (!pid) {
      setKolRemittanceError("請先選擇要代填的專案");
      return;
    }
    const row = kolAdvanceCandidates.find((r) => r.專案ID === pid);
    const isAdvanceUnpaid = row?.結帳狀態 === "未入帳";
    const 發票號碼 = kolAdvanceForm.KOL發票號碼.trim();
    if (!發票號碼) {
      setKolRemittanceError("請先幫老師填入發票號碼（請款憑證）");
      return;
    }
    const 匯款日期 = kolAdvanceForm.匯款日期.trim() || new Date().toISOString().slice(0, 10);
    const 匯款金額 =
      kolAdvanceForm.匯款金額.trim() ||
      kolAdvanceForm.KOL發票金額.trim() ||
      row?.預設匯款金額 ||
      row?.KOL費用未稅 ||
      "";
    const 付款對象 = kolAdvanceForm.付款對象.trim() || row?.KOL名稱 || "";
    const defaultNote = isAdvanceUnpaid
      ? "代墊：廠商尚未入帳"
      : "內部代填憑證並登記匯款（跳過待提領）";
    const 備註 = kolAdvanceForm.備註.trim() || defaultNote;
    if (
      !window.confirm(
        isAdvanceUnpaid
          ? `確定代填憑證並以「代墊」登記「${row?.專案名稱 || pid}」已匯款？\n發票：${發票號碼}\n不會填寫廠商付款日期。\n老師端會直接顯示「已匯款」，無法再提領請款。`
          : `確定代填憑證並直接登記「${row?.專案名稱 || pid}」已匯款？\n發票：${發票號碼}\n將跳過老師「可請款／待提領」，老師端直接顯示已匯款。`
      )
    ) {
      return;
    }
    setKolAdvanceSaving(true);
    setKolRemittanceError(null);
    try {
      const credRes = await fetch("/api/kol-invoices", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          專案ID: pid,
          KOL發票號碼: 發票號碼,
          KOL發票日期: kolAdvanceForm.KOL發票日期.trim() || null,
          KOL發票金額: kolAdvanceForm.KOL發票金額.trim() || 匯款金額 || null,
          KOL發票備註: isAdvanceUnpaid
            ? "代墊代填憑證（廠商尚未入帳）"
            : "內部代填憑證（跳過待提領）",
        }),
      });
      const credData = (await safeResJson(credRes)) as { ok?: boolean; error?: string };
      if (!credRes.ok || !credData.ok) {
        setKolRemittanceError(credData.error ?? "代填請款憑證失敗");
        return;
      }

      const res = await fetch("/api/kol-remittance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          專案ID: pid,
          匯款日期,
          匯款金額,
          付款對象,
          備註,
          代墊: isAdvanceUnpaid,
        }),
      });
      const data = (await safeResJson(res)) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setKolRemittanceError(data.error ?? "登記匯款失敗（憑證已寫入，可再試登記匯款）");
        return;
      }
      setKolAdvanceSelectedPid("");
      setKolAdvanceForm({
        匯款日期: new Date().toISOString().slice(0, 10),
        匯款金額: "",
        付款對象: "",
        備註: "",
        KOL發票號碼: "",
        KOL發票日期: "",
        KOL發票金額: "",
      });
      setFinanceKolRemittanceTab("remitted");
      await Promise.all([
        loadKolRemittanceList(),
        loadKolAdvanceCandidates(),
        refreshDashboardData(["payments"]),
      ]);
    } catch (e) {
      setKolRemittanceError(e instanceof Error ? e.message : "登記失敗");
    } finally {
      setKolAdvanceSaving(false);
    }
  }, [
    kolAdvanceSelectedPid,
    kolAdvanceCandidates,
    kolAdvanceForm,
    loadKolRemittanceList,
    loadKolAdvanceCandidates,
    refreshDashboardData,
  ]);

  const registerKolRemittance = useCallback(
    async (row: (typeof kolRemittanceItems)[number]) => {
      const pid = String(row.專案ID ?? "").trim();
      if (!pid) return;
      const draft = kolRemitDrafts[pid] ?? {
        匯款日期: "",
        匯款金額: row.KOL費用未稅 || "",
        付款對象: row.KOL名稱 || "",
        備註: "",
      };
      const 匯款日期 = draft.匯款日期.trim() || new Date().toISOString().slice(0, 10);
      setKolRemittanceSavingPid(pid);
      setKolRemittanceError(null);
      try {
        const res = await fetch("/api/kol-remittance", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            專案ID: pid,
            匯款日期,
            匯款金額: draft.匯款金額,
            付款對象: draft.付款對象,
            備註: draft.備註,
          }),
        });
        const data = (await safeResJson(res)) as { ok?: boolean; error?: string };
        if (!res.ok || !data.ok) {
          setKolRemittanceError(data.error ?? "登記匯款失敗");
          return;
        }
        await Promise.all([loadKolRemittanceList(), refreshDashboardData(["payments"])]);
      } catch (e) {
        setKolRemittanceError(e instanceof Error ? e.message : "登記匯款失敗");
      } finally {
        setKolRemittanceSavingPid(null);
      }
    },
    [kolRemitDrafts, loadKolRemittanceList, refreshDashboardData]
  );

  const revokeKolRemittanceRegistration = useCallback(
    async (row: (typeof kolRemittanceItems)[number]) => {
      const pid = String(row.專案ID ?? "").trim();
      if (!pid) return;
      if (
        !window.confirm(
          `確定撤回「${row.專案名稱 || pid}」的匯款登記？\n會清除匯款日期，並刪除對應的 KOL 付款記錄；請款憑證會保留，狀態回到待匯款。`
        )
      ) {
        return;
      }
      setKolRemittanceSavingPid(pid);
      setKolRemittanceError(null);
      try {
        const res = await fetch("/api/kol-remittance", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ 專案ID: pid }),
        });
        const data = (await safeResJson(res)) as { ok?: boolean; error?: string };
        if (!res.ok || !data.ok) {
          setKolRemittanceError(data.error ?? "撤回匯款失敗");
          return;
        }
        setFinanceKolRemittanceTab("pending");
        await Promise.all([
          loadKolRemittanceList(),
          canRegisterKolAdvanceRemit ? loadKolAdvanceCandidates() : Promise.resolve(),
          refreshDashboardData(["payments"]),
        ]);
      } catch (e) {
        setKolRemittanceError(e instanceof Error ? e.message : "撤回匯款失敗");
      } finally {
        setKolRemittanceSavingPid(null);
      }
    },
    [
      loadKolRemittanceList,
      loadKolAdvanceCandidates,
      canRegisterKolAdvanceRemit,
      refreshDashboardData,
    ]
  );

  const openKolRemitBatch = useCallback(() => {
    if (selectedKolRemitPids.length === 0) {
      setKolRemittanceError("請先勾選要登記匯款的專案");
      return;
    }
    setKolRemitBatchDate(new Date().toISOString().slice(0, 10));
    setKolRemitBatchOpen(true);
  }, [selectedKolRemitPids.length]);

  const submitKolRemitBatch = useCallback(async () => {
    if (selectedKolRemitPids.length === 0) return;
    const 匯款日期 = kolRemitBatchDate.trim() || new Date().toISOString().slice(0, 10);
    setKolRemitBatchSaving(true);
    setKolRemittanceError(null);
    try {
      const items = selectedKolRemitPids.map((pid) => {
        const row = kolRemittancePendingItems.find((r) => r.專案ID === pid);
        const draft = kolRemitDrafts[pid];
        return {
          專案ID: pid,
          匯款日期,
          匯款金額:
            draft?.匯款金額 ||
            (row?.請款方式 === "勞務報酬"
              ? row.實領金額 || row.給付總額 || row.KOL費用未稅 || ""
              : row?.KOL費用未稅 || ""),
          付款對象: draft?.付款對象 || row?.KOL名稱 || "",
          備註: draft?.備註 || "",
        };
      });
      const res = await fetch("/api/kol-remittance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items, 匯款日期 }),
      });
      const data = (await safeResJson(res)) as {
        ok?: boolean;
        error?: string;
        updated?: number;
        failed?: Array<{ 專案ID: string; error: string }>;
      };
      if (!res.ok || !data.ok) {
        setKolRemittanceError(data.error ?? "批次登記匯款失敗");
        return;
      }
      setKolRemitBatchOpen(false);
      setSelectedKolRemitPids([]);
      if (data.failed && data.failed.length > 0) {
        setKolRemittanceError(
          `已登記 ${data.updated ?? 0} 筆；失敗：${data.failed.map((f) => `${f.專案ID}（${f.error}）`).join("、")}`
        );
      }
      await Promise.all([loadKolRemittanceList(), refreshDashboardData(["payments"])]);
    } catch (e) {
      setKolRemittanceError(e instanceof Error ? e.message : "批次登記匯款失敗");
    } finally {
      setKolRemitBatchSaving(false);
    }
  }, [
    selectedKolRemitPids,
    kolRemitBatchDate,
    kolRemitDrafts,
    kolRemittancePendingItems,
    loadKolRemittanceList,
    refreshDashboardData,
  ]);

  const revokeKolClaimFromFinance = useCallback(
    async (row: { 專案ID: string; 專案名稱?: string | null }) => {
      const pid = String(row.專案ID ?? "").trim();
      if (!pid) return;
      if (
        !window.confirm(
          `確定撤回「${row.專案名稱 || pid}」的請款憑證？\n清除後會回到可請款（若為批次提領，同批未匯款專案會一併撤回）。`
        )
      ) {
        return;
      }
      setKolRemittanceSavingPid(pid);
      setKolRemittanceError(null);
      try {
        const res = await fetch("/api/kol-invoices", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ 專案ID: pid }),
        });
        const data = (await safeResJson(res)) as { ok?: boolean; error?: string; cleared?: number };
        if (!res.ok || !data.ok) {
          setKolRemittanceError(data.error ?? "撤回請款失敗");
          return;
        }
        await loadKolRemittanceList();
      } catch (e) {
        setKolRemittanceError(e instanceof Error ? e.message : "撤回請款失敗");
      } finally {
        setKolRemittanceSavingPid(null);
      }
    },
    [loadKolRemittanceList]
  );

  const deletePaymentRecordsByIdList = useCallback(
    async (ids: string[]) => {
      const cleanIds = [...new Set(ids.map((id) => String(id ?? "").trim()).filter(Boolean))];
      if (cleanIds.length === 0) return;
      const label = cleanIds.length === 1 ? "這筆付款記錄" : `已選取的 ${cleanIds.length} 筆付款記錄`;
      if (!window.confirm(`確定要刪除${label}？此操作無法復原。`)) return;
      setPaymentEditError(null);
      setDeletingPaymentIds((prev) => [...new Set([...prev, ...cleanIds])]);
      try {
        const res = await fetch("/api/finance-payments", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: cleanIds }),
        });
        const data = (await safeResJson(res)) as { ok?: boolean; error?: string; count?: number };
        if (!res.ok || data.ok === false) {
          setPaymentEditError(String(data.error ?? "刪除失敗"));
          return;
        }
        const deletedSet = new Set(cleanIds);
        setPaymentRecords((prev) => prev.filter((r) => !r.id || !deletedSet.has(r.id)));
        setPaymentDirtyIds((prev) => prev.filter((id) => !deletedSet.has(id)));
      } catch (e) {
        setPaymentEditError(e instanceof Error ? e.message : "刪除失敗");
      } finally {
        const done = new Set(cleanIds);
        setDeletingPaymentIds((prev) => prev.filter((id) => !done.has(id)));
      }
    },
    []
  );

  useEffect(() => {
    if (activeSection !== "finance") return;
    void loadKolRemittanceList();
    if (canRegisterKolAdvanceRemit) void loadKolAdvanceCandidates();
  }, [activeSection, loadKolRemittanceList, loadKolAdvanceCandidates, canRegisterKolAdvanceRemit]);

  /** 從勞報下載分頁返回時，刷新「已下載」注記 */
  useEffect(() => {
    if (activeSection !== "finance" || financeSubTab !== "kolRemittance") return;
    const onVis = () => {
      if (document.visibilityState !== "visible") return;
      void loadKolRemittanceList({ preserveSelection: true });
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [activeSection, financeSubTab, loadKolRemittanceList]);

  useEffect(() => {
    if (financeKolRemittanceTab !== "pending") {
      setSelectedKolRemitPids([]);
      setKolRemitBatchOpen(false);
    }
  }, [financeKolRemittanceTab]);

  const loadKolPortalPreviewOptions = useCallback(async () => {
    if (!canPreviewKolPortalView) return;
    setKolPortalPreviewLoading(true);
    setKolPortalPreviewError(null);
    try {
      const res = await fetch("/api/kol/preview", { cache: "no-store" });
      const data = (await safeResJson(res)) as {
        ok?: boolean;
        error?: string;
        options?: Array<{ partnerId: string; partnerName: string; projectCount: number }>;
      };
      if (!res.ok || !data.ok) {
        setKolPortalPreviewError(data.error ?? "讀取 KOL 清單失敗");
        return;
      }
      setKolPortalPreviewOptions(Array.isArray(data.options) ? data.options : []);
    } catch (e) {
      setKolPortalPreviewError(e instanceof Error ? e.message : "讀取失敗");
    } finally {
      setKolPortalPreviewLoading(false);
    }
  }, [canPreviewKolPortalView]);

  useEffect(() => {
    if (financeSubTab === "kolPortalView" && !canPreviewKolPortalView) {
      setFinanceSubTab("kolRemittance");
    }
  }, [financeSubTab, canPreviewKolPortalView]);

  useEffect(() => {
    if (activeSection !== "finance" || financeSubTab !== "kolPortalView") return;
    void loadKolPortalPreviewOptions();
  }, [activeSection, financeSubTab, loadKolPortalPreviewOptions]);

  const openKolPortalPreview = useCallback((partnerId: string) => {
    const id = String(partnerId ?? "").trim();
    if (!id) {
      window.alert("此 KOL 尚未對應合作夥伴 PartnerID，無法開啟老師視角。");
      return;
    }
    window.open(`/kol?previewPartner=${encodeURIComponent(id)}`, "_blank", "noopener,noreferrer");
  }, []);

  const openKolLaborReceipt = useCallback((專案ID: string) => {
    const pid = String(專案ID ?? "").trim();
    if (!pid) return;
    window.open(`/kol-labor-receipts?專案ID=${encodeURIComponent(pid)}`, "_blank", "noopener,noreferrer");
  }, []);

  const openKolLaborReceiptBatch = useCallback((projectIds: string[]) => {
    const ids = [...new Set(projectIds.map((p) => String(p ?? "").trim()).filter(Boolean))];
    if (ids.length === 0) {
      window.alert("請先勾選勞務報酬請款的專案");
      return;
    }
    if (ids.length === 1) {
      openKolLaborReceipt(ids[0]!);
      return;
    }
    window.open(
      `/kol-labor-receipts?專案IDs=${encodeURIComponent(ids.join(","))}`,
      "_blank",
      "noopener,noreferrer"
    );
  }, [openKolLaborReceipt]);

  const openNeverDownloadedKolLaborReceipts = useCallback(() => {
    const ids = kolLaborDownloadRows.map((r) => r.專案ID);
    if (ids.length === 0) {
      window.alert("目前分頁沒有勞報可下載");
      return;
    }
    openKolLaborReceiptBatch(ids);
  }, [kolLaborDownloadRows, openKolLaborReceiptBatch]);

  const searchedKolPortalPreviewOptions = useMemo(() => {
    const q = kolPortalPreviewSearch.trim().toLowerCase();
    if (!q) return kolPortalPreviewOptions;
    return kolPortalPreviewOptions.filter(
      (o) =>
        o.partnerName.toLowerCase().includes(q) ||
        o.partnerId.toLowerCase().includes(q)
    );
  }, [kolPortalPreviewOptions, kolPortalPreviewSearch]);

  const refetchTasksOnly = useCallback(async () => {
    try {
      const res = await fetch("/api/tasks", { cache: "no-store" });
      const data = (await safeResJson(res)) as { ok?: boolean; tasks?: TaskRow[] };
      if (res.ok && data.ok && Array.isArray(data.tasks)) setTasks(data.tasks);
    } catch {
      /* 忽略 */
    }
  }, []);

  /** 登入時已讀過任務。停在大總表／任務不再定時整表重讀；從別的分頁切回來才讀一次。 */
  const taskListSectionRef = useRef<string | null>(null);
  useEffect(() => {
    if (!me || !activeSection) return;
    const prev = taskListSectionRef.current;
    taskListSectionRef.current = activeSection;
    if (activeSection !== "tasks" && activeSection !== "master") return;
    if (prev === null || prev === "tasks" || prev === "master") return;
    void refetchTasksOnly();
  }, [me, activeSection, refetchTasksOnly]);

  /** 新增／編輯合作夥伴 Modal 開啟時：自 DB 重新載入 Users 與表單選項（人員增刪後清單即更新） */
  useEffect(() => {
    if (!showCreatePartner && !showEditPartner) return;
    void refreshDashboardData(["users"]);
    void fetchPartnerFormOptions();
  }, [showCreatePartner, showEditPartner, refreshDashboardData, fetchPartnerFormOptions]);

  const bootstrapDashboardSession = useCallback(async (): Promise<boolean> => {
    try {
      const sess = await fetchSessionWithRetry();
      if (!sess.ok || !sess.user) {
        if (typeof document !== "undefined") {
          const m = document.cookie.match(/(?:^|;\s*)erp_session_exp=([^;]+)/);
          const exp = m ? Number(decodeURIComponent(m[1]).trim()) : 0;
          if (exp > 0 && exp * 1000 <= Date.now()) {
            setSessionEndNotice("您的登入已過期，請重新登入後再繼續操作。");
          }
        }
        setNeedsAuth(true);
        setLoading(false);
        return false;
      }
      const user = sess.user as unknown as User;
      const role = String(user.role ?? "").trim();
      if (role === "KOL") {
        window.location.replace("/kol");
        return true;
      }
      if (role === "外包") {
        window.location.replace("/production-case/vendor");
        return true;
      }
      if (role === "製作案主") {
        window.location.replace("/production-case/client");
        return true;
      }
      setMe(user);
      setNeedsAuth(false);
      setSessionEndNotice(null);
      setError(null);
      setLoading(false);
      await refreshDashboardData(["users", "master", "tasks", "partners", "myVisibility", "systemConfig"]);
      void refreshDashboardData(["visibilityRules", "invoices", "finance", "payout"]);
      return true;
    } catch {
      setError("無法驗證登入狀態，請稍後再試");
      setLoading(false);
      return false;
    }
  }, [refreshDashboardData]);

  const handleSessionEnd = useCallback((reason: "expired" | "invalid") => {
    setMe(null);
    setNeedsAuth(true);
    setLoading(false);
    setSessionEndNotice(
      reason === "invalid"
        ? "登入狀態已失效，請重新登入後再繼續操作。"
        : "您的登入已過期，請重新登入後再繼續操作。"
    );
  }, []);

  const endUserPreview = useCallback(() => {
    setPreviewTarget(null);
    setPreviewError(null);
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    url.searchParams.delete("previewUser");
    window.history.replaceState({}, "", url.pathname + url.search + url.hash);
  }, []);

  const openUserPreview = useCallback((user: User) => {
    const role = String(user.role ?? "").trim();
    if (role === "KOL") {
      const scope = String(user.scope ?? "").trim();
      if (scope) {
        window.open(`/kol?previewPartner=${encodeURIComponent(scope)}`, "_blank", "noopener,noreferrer");
        return;
      }
      window.alert("此 KOL 帳號尚未設定 scope（PartnerID），請先綁定後再開老師視角。");
      return;
    }
    window.open(`/dashboard?previewUser=${encodeURIComponent(user.email)}`, "_blank", "noopener,noreferrer");
  }, []);

  /** 帳號視角：依員工／老師分頁 + 關鍵字篩選 */
  const perspectiveUsers = useMemo(() => {
    const isKol = (u: User) => String(u.role ?? "").trim() === "KOL";
    const pool = users.filter((u) => (userPerspectiveKind === "kol" ? isKol(u) : !isKol(u)));
    const q = userPerspectiveSearch.trim().toLowerCase();
    if (!q) return pool;
    return pool.filter((u) => {
      const hay = [u.email, u.name, u.role, u.dept, u.scope]
        .map((v) => String(v ?? "").toLowerCase())
        .join(" ");
      return hay.includes(q);
    });
  }, [users, userPerspectiveKind, userPerspectiveSearch]);

  /** URL ?previewUser= → 載入目標可見性（僅董事長／管理者） */
  useEffect(() => {
    if (!me || !canManageVisibility) return;
    if (typeof window === "undefined") return;
    const email = String(new URLSearchParams(window.location.search).get("previewUser") ?? "")
      .trim()
      .toLowerCase();
    if (!email) {
      setPreviewTarget(null);
      setPreviewError(null);
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    setPreviewError(null);
    void (async () => {
      try {
        const res = await fetch(`/api/users/preview?email=${encodeURIComponent(email)}`, { cache: "no-store" });
        const data = (await safeResJson(res)) as {
          ok?: boolean;
          error?: string;
          user?: User;
          visibility?: {
            tables: string[];
            columns: Record<string, string[]>;
            overview_kpis?: string[] | null;
          };
          kolPreview?: { partnerId?: string | null; error?: string };
        };
        if (cancelled) return;
        if (!res.ok || !data.ok || !data.user) {
          setPreviewTarget(null);
          setPreviewError(data.error ?? "無法載入使用者視角");
          return;
        }
        if (String(data.user.role ?? "").trim() === "KOL") {
          const pid = String(data.kolPreview?.partnerId ?? "").trim();
          if (pid) {
            window.location.replace(`/kol?previewPartner=${encodeURIComponent(pid)}`);
            return;
          }
          setPreviewTarget(null);
          setPreviewError(data.kolPreview?.error ?? "此 KOL 帳號無法開啟老師視角");
          return;
        }
        setPreviewTarget({
          user: data.user,
          visibility: data.visibility ?? { tables: [], columns: {}, overview_kpis: null },
        });
      } catch (e) {
        if (!cancelled) {
          setPreviewTarget(null);
          setPreviewError(e instanceof Error ? e.message : "無法載入使用者視角");
        }
      } finally {
        if (!cancelled) setPreviewLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [me, canManageVisibility]);

  useEffect(() => {
    if (sessionBootstrappedRef.current) return;
    sessionBootstrappedRef.current = true;
    void bootstrapDashboardSession();
  }, [bootstrapDashboardSession]);

  /** 若已在其他分頁登入，回到此分頁時自動重試 session（免重登） */
  useEffect(() => {
    if (!needsAuth || me) return;
    const onVis = () => {
      if (document.visibilityState !== "visible") return;
      void bootstrapDashboardSession();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [needsAuth, me, bootstrapDashboardSession]);

  const handleDashboardLoginSuccess = useCallback(
    async (user: Record<string, unknown>) => {
      const role = String(user.role ?? "").trim();
      if (role === "KOL") {
        window.location.replace("/kol");
        return;
      }
      if (role === "外包") {
        window.location.replace("/production-case/vendor");
        return;
      }
      if (role === "製作案主") {
        window.location.replace("/production-case/client");
        return;
      }
      setLoading(true);
      setNeedsAuth(false);
      setSessionEndNotice(null);
      setMe(user as unknown as User);
      setError(null);
      setLoading(false);
      await refreshDashboardData(["users", "master", "tasks", "partners", "myVisibility", "systemConfig"]);
      void refreshDashboardData(["visibilityRules", "invoices", "finance", "payout"]);
    },
    [refreshDashboardData]
  );

  useEffect(() => {
    try {
      const v = localStorage.getItem("sdh-dashboard-sidebar-collapsed");
      if (v === "1") setSidebarCollapsed(true);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem("sdh-dashboard-sidebar-collapsed", sidebarCollapsed ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [sidebarCollapsed]);

  useEffect(() => {
    try {
      localStorage.setItem("sdh-master-subtab", masterSubTab);
    } catch {
      /* ignore */
    }
  }, [masterSubTab]);

  useEffect(() => {
    try {
      localStorage.setItem("sdh-master-lifecycle-tab", masterLifecycleTab);
    } catch {
      /* ignore */
    }
  }, [masterLifecycleTab]);

  useEffect(() => {
    try {
      localStorage.setItem("sdh-master-long-term-filter", masterLongTermFilter);
    } catch {
      /* ignore */
    }
  }, [masterLongTermFilter]);

  useEffect(() => {
    try {
      localStorage.setItem("sdh-master-created-sort-direction", masterCreatedSortDirection);
    } catch {
      /* ignore */
    }
  }, [masterCreatedSortDirection]);

  useEffect(() => {
    try {
      localStorage.setItem("sdh-tasks-lifecycle-tab", tasksLifecycleTab);
    } catch {
      /* ignore */
    }
  }, [tasksLifecycleTab]);

  useEffect(() => {
    try {
      const fromUrl = new URLSearchParams(window.location.search).get("financeSubTab")?.trim();
      if (fromUrl) return;
      const v = localStorage.getItem("sdh-finance-subtab");
      if (
        v === "invoices" ||
        v === "invoiceReview" ||
        v === "byProject" ||
        v === "payments" ||
        v === "collectionSubmissions" ||
        v === "kolRemittance" ||
        v === "kolPortalView" ||
        v === "employeePayout"
      )
        setFinanceSubTab(v);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem("sdh-finance-subtab", financeSubTab);
    } catch {
      /* ignore */
    }
  }, [financeSubTab]);

  useEffect(() => {
    if (financeSubTab !== "invoiceReview" || !me) return;
    if (me.role !== "董事長" && me.role !== "會計") {
      setFinanceSubTab("invoices");
    }
  }, [financeSubTab, me]);

  useEffect(() => {
    try {
      const v = localStorage.getItem("sdh-payout-workflow-tab");
      if (v === "pending_vendor" || v === "pending_payout" || v === "settled") setPayoutWorkflowTab(v);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem("sdh-payout-workflow-tab", payoutWorkflowTab);
    } catch {
      /* ignore */
    }
  }, [payoutWorkflowTab]);

  /** system_config 首次載入後還原大總表子分頁（僅一次） */
  const masterSubTabRestored = useRef(false);
  useEffect(() => {
    if (masterSubTabRestored.current || !systemConfig) return;
    masterSubTabRestored.current = true;
    try {
      const v = localStorage.getItem("sdh-master-subtab");
      if (!v) return;
      const opts = systemConfig.project_types ?? [...PROJECT_TYPES];
      if (v === "全部" || opts.includes(v)) setMasterSubTab(v);
    } catch {
      /* ignore */
    }
  }, [systemConfig]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#faf8f5] p-8">
        <p className="text-lg font-semibold text-stone-500">載入中...</p>
      </div>
    );
  }

  if (needsAuth && !me) {
    const sp = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
    const hasTaskLink = Boolean(sp?.get("project") || sp?.get("task"));
    return (
      <ErpLoginPanel
        subtitle={
          hasTaskLink
            ? "請登入以查看任務；若您已在其他分頁登入，完成登入後將直接開啟該專案（網址已保留）"
            : "請登入以使用 Dashboard"
        }
        sessionNotice={sessionEndNotice}
        onSuccess={handleDashboardLoginSuccess}
      />
    );
  }

  if (error && !me) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#faf8f5] p-8">
        <p className="text-lg font-semibold text-amber-800">{error}</p>
        <button
          type="button"
          onClick={() => {
            setError(null);
            setLoading(true);
            void bootstrapDashboardSession();
          }}
          className="mt-4 inline-block rounded-xl bg-amber-500 px-4 py-2.5 text-sm font-bold text-slate-900 transition hover:bg-amber-400"
        >
          重試
        </button>
      </div>
    );
  }

  async function handleLogout() {
    await fetch("/api/auth/session", { method: "DELETE", credentials: "include" });
    window.location.href = "/";
  }

  async function handleChangeMyPassword(e: React.FormEvent) {
    e.preventDefault();
    setChangePasswordError(null);
    setChangePasswordMessage(null);
    const currentPassword = changePasswordForm.currentPassword.trim();
    const newPassword = changePasswordForm.newPassword.trim();
    const confirmPassword = changePasswordForm.confirmPassword.trim();
    if (!currentPassword || !newPassword || !confirmPassword) {
      setChangePasswordError("請完整填寫目前密碼、新密碼與確認密碼");
      return;
    }
    if (newPassword.length < 6) {
      setChangePasswordError("新密碼至少需要 6 個字元");
      return;
    }
    if (newPassword !== confirmPassword) {
      setChangePasswordError("新密碼與確認密碼不一致");
      return;
    }
    setChangingPassword(true);
    try {
      const res = await fetch("/api/users/password", {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = (await safeResJson(res)) as { ok?: boolean; error?: string; message?: string };
      if (!res.ok || !data.ok) {
        const fromApi = typeof data.error === "string" ? data.error.trim() : "";
        const errText = fromApi
          ? fromApi
          : `修改密碼失敗（HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ""}）`;
        setChangePasswordError(errText);
        setChangingPassword(false);
        return;
      }
      setChangePasswordMessage(data.message ?? "密碼已更新");
      setChangePasswordForm({ currentPassword: "", newPassword: "", confirmPassword: "" });
    } catch (err) {
      setChangePasswordError(
        err instanceof Error ? err.message : `請求失敗：${String(err)}`
      );
    }
    setChangingPassword(false);
  }

  const renderMasterSideTasks = () => {
    if (!selectedMaster) return null;
    const row = selectedMaster;
    const pid = String(row.專案ID ?? "");
    const projectTasksAll = sortTaskRows(
      tasks.filter((t) => (t.專案ID ?? "").trim().toLowerCase() === pid.trim().toLowerCase()),
      tasksSortMode
    );
    const projectTasksOpen = projectTasksAll.filter((t) => !Boolean(t.任務完成));
    const projectTasksDone = projectTasksAll.filter((t) => Boolean(t.任務完成));
    const projectTasks = expandedTasksShowCompleted ? projectTasksAll : projectTasksOpen;
    return (
      <>
<div className="mb-3 flex flex-wrap items-center justify-between gap-2">
  <h3 className="text-sm font-bold uppercase tracking-wider text-amber-800">
    此專案任務
    <span className="ml-2 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-bold normal-case tracking-normal text-amber-900">
      {expandedTasksShowCompleted
        ? `${projectTasksAll.length} 筆`
        : `進行中 ${projectTasksOpen.length}`}
    </span>
    {!expandedTasksShowCompleted && projectTasksDone.length > 0 ? (
      <span className="ml-1 text-[10px] font-medium normal-case tracking-normal text-stone-500">
        （已完成 {projectTasksDone.length} 筆已隱藏）
      </span>
    ) : null}
  </h3>
  {me?.role && me.role !== "KOL" && isInvoiceEInvoiceLive() ? (
    <Link
      href={`/invoice?project=${encodeURIComponent(pid)}`}
      className="rounded-lg border border-sky-200 bg-white px-2.5 py-1 text-[11px] font-bold text-sky-800 hover:bg-sky-50"
    >
      開立發票
    </Link>
  ) : null}
  {projectTasksDone.length > 0 ? (
    <button
      type="button"
      onClick={() => setExpandedTasksShowCompleted((v) => !v)}
      className="rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-stone-600 transition hover:border-amber-300 hover:bg-amber-50 hover:text-amber-900"
    >
      {expandedTasksShowCompleted ? "只看進行中" : "顯示已完成"}
    </button>
  ) : null}
</div>
<div className="mb-4 max-w-full overflow-x-auto rounded-lg border border-stone-200/90">
  {/*
    inline-table：避免在整欄寬的 td 內被撐成 100% 寬（與上方專案列無對齊需求）
  */}
  <table className="inline-table max-w-full align-top border-collapse divide-y divide-stone-200">
    <thead className="bg-amber-100/80">
      <tr>
        <th className="w-[10rem] max-w-[11rem] px-3 py-2 text-left text-xs font-semibold uppercase text-stone-500">
          任務
        </th>
        <th className="whitespace-nowrap px-3 py-2 text-left text-xs font-semibold uppercase text-stone-500">
          任務類型
        </th>
        <th className="whitespace-nowrap px-3 py-2 text-left text-xs font-semibold uppercase text-stone-500">
          任務負責人
        </th>
        <th className="max-w-[10rem] px-3 py-2 text-left text-xs font-semibold uppercase text-stone-500">
          備註
        </th>
        <th className="whitespace-nowrap px-3 py-2 text-center text-xs font-semibold uppercase text-stone-500">
          到期日
        </th>
        <th className="whitespace-nowrap px-3 py-2 text-center text-xs font-semibold uppercase text-stone-500">
          開始時間
        </th>
        <th className="whitespace-nowrap px-3 py-2 text-center text-xs font-semibold uppercase text-stone-500">
          完成時間
        </th>
        <th className="w-[7.5rem] min-w-[7.5rem] whitespace-nowrap px-2 py-2 text-center text-xs font-semibold uppercase text-stone-500">
          完成
        </th>
        <th className="w-12 min-w-[2.75rem] whitespace-nowrap px-2 py-2 text-center text-xs font-semibold uppercase text-stone-500">
          刪除
        </th>
      </tr>
    </thead>
    <tbody className="divide-y divide-stone-200 bg-white/90">
      {projectTasks.length === 0 ? (
        <tr>
          <td colSpan={9} className="px-3 py-4 text-center text-sm text-stone-500">
            {projectTasksAll.length === 0
              ? "尚無任務，請點「新增任務」新增"
              : "目前沒有進行中任務（可點「顯示已完成」查看）"}
          </td>
        </tr>
      ) : (
        projectTasks.map((t, i) => (
          <tr
            key={t.任務ID ?? i}
            className="cursor-pointer hover:bg-amber-50/80"
            onClick={() => setSelectedTask(t)}
          >
            <td
              className="w-[10rem] max-w-[11rem] px-3 py-2.5 text-sm text-stone-900 align-top"
              title={t.任務 ? String(t.任務) : undefined}
            >
              <span className="line-clamp-2 break-words">{t.任務 ?? "—"}</span>
            </td>
            <td className="whitespace-nowrap px-3 py-2.5 text-sm text-stone-600">{t.任務類型 ?? "—"}</td>
            <td className="whitespace-nowrap px-3 py-2.5 text-sm text-stone-600">
              <span className="inline-flex items-center gap-1">
                {t.任務負責人 ?? "—"}
                {t.任務負責人 && t.任務ID && (
                  <button
                    type="button"
                    onClick={async (ev) => {
                      ev.stopPropagation();
                      if (!t.任務ID) return;
                      setRemindingTaskId(t.任務ID);
                      try {
                        await fetch("/api/tasks/remind", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ 任務ID: t.任務ID }),
                        });
                      } finally {
                        setRemindingTaskId(null);
                      }
                    }}
                    disabled={remindingTaskId === t.任務ID}
                    className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border border-stone-300 bg-stone-50 text-stone-500 transition hover:border-amber-300 hover:bg-amber-50 hover:text-amber-800 disabled:opacity-50"
                    title="發信提醒"
                  >
                    {remindingTaskId === t.任務ID ? (
                      <span className="h-2.5 w-2.5 animate-spin rounded-full border-2 border-amber-400 border-t-transparent" />
                    ) : (
                      <svg className="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                      </svg>
                    )}
                  </button>
                )}
              </span>
            </td>
            <td className="max-w-[10rem] px-3 py-2.5 text-xs text-stone-600 align-top">
              <span className="line-clamp-3 break-words" title={t.備註 ? String(t.備註) : undefined}>
                {t.備註?.trim() ? t.備註 : "—"}
              </span>
            </td>
            <td
              className="whitespace-nowrap px-3 py-2.5 text-center text-xs tabular-nums align-top"
              onClick={(ev) => ev.stopPropagation()}
            >
              <input
                type="date"
                value={t.到期日?.trim() ? t.到期日.trim().slice(0, 10) : ""}
                onChange={async (ev) => {
                  if (!t.任務ID) return;
                  const v = ev.target.value.trim();
                  try {
                    const res = await fetch("/api/tasks", {
                      method: "PATCH",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        任務ID: t.任務ID,
                        到期日: v || null,
                      }),
                    });
                    const data = (await safeResJson(res)) as { ok?: boolean; task?: TaskRow };
                    if (res.ok && data.ok && data.task) {
                      setTasks((prev) => prev.map((x) => (x.任務ID === t.任務ID ? data.task! : x)));
                    }
                  } catch {
                    /* 忽略 */
                  }
                }}
                className={`max-w-[9.5rem] rounded border px-1.5 py-1 text-xs ${
                  getTaskDueUiStatus(t.任務完成, t.到期日) === "overdue"
                    ? "border-red-300 bg-red-50 text-red-900"
                    : getTaskDueUiStatus(t.任務完成, t.到期日) === "soon"
                      ? "border-amber-300 bg-amber-50 text-amber-900"
                      : "border-stone-200 bg-white text-stone-800"
                }`}
                title="在此設定到期日；點列其餘處可開啟完整編輯"
              />
            </td>
            <td className="whitespace-nowrap px-3 py-2.5 text-center text-xs tabular-nums text-stone-600">
              {formatTaskDisplayTime(t.開始時間)}
            </td>
            <td className="whitespace-nowrap px-3 py-2.5 text-center text-xs tabular-nums text-stone-600">
              {formatTaskDisplayTime(t.完成時間)}
            </td>
            <td className="w-[7.5rem] min-w-[7.5rem] px-1 py-2 text-center align-middle" onClick={(ev) => ev.stopPropagation()}>
              <TaskCompleteActions
                task={t}
                compact
                busy={taskCompleteBusyId === t.任務ID}
                onToggleComplete={toggleTaskComplete}
                onCompleteAndAssignNext={openCompleteAndAssignNext}
              />
            </td>
            <td className="w-12 min-w-[2.75rem] px-2 py-2.5 text-center align-middle" onClick={(ev) => ev.stopPropagation()}>
              <TaskDeleteButton
                task={t}
                deleting={deletingTaskId === t.任務ID}
                onRequestDelete={() => setPendingDeleteTask(t)}
              />
            </td>
          </tr>
        ))
      )}
    </tbody>
  </table>
</div>
{addingTaskFor === pid ? (
  <form
    className="flex flex-wrap items-end gap-3 rounded-lg border border-amber-200 bg-amber-500/5 p-4"
    onSubmit={async (e) => {
      e.preventDefault();
      setAddTaskError(null);
      if (!newTaskForm.任務名稱.trim()) {
        setAddTaskError("請填寫任務名稱");
        return;
      }
      setAddingTask(true);
      try {
        const res = await fetch("/api/tasks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            專案ID: pid,
            專案名稱: row.專案名稱 ?? "",
            任務名稱: newTaskForm.任務名稱.trim(),
            任務類型: newTaskForm.任務類型.trim() || null,
            負責人: newTaskForm.任務負責人.trim() || null,
            備註: newTaskForm.備註.trim() || null,
            到期日: newTaskForm.到期日.trim() || null,
          }),
        });
        const data = (await safeResJson(res)) as { ok?: boolean; error?: string; task?: TaskRow };
        if (!res.ok || !data.ok) {
          setAddTaskError(data.error ?? "新增失敗");
          setAddingTask(false);
          return;
        }
        setTasks((prev) => [data.task!, ...prev]);
        setNewTaskForm({ 任務名稱: "", 任務類型: "", 任務負責人: "", 到期日: "", 備註: "" });
        setAddingTaskFor(null);
      } catch (err: unknown) {
        setAddTaskError(err instanceof Error ? err.message : "新增失敗");
      }
      setAddingTask(false);
    }}
  >
    {addTaskError && <p className="w-full text-sm text-amber-800">{addTaskError}</p>}
    <div>
      <label className="mb-1 block text-xs font-semibold text-stone-500">任務名稱</label>
      <input
        type="text"
        value={newTaskForm.任務名稱}
        onChange={(e) => setNewTaskForm((f) => ({ ...f, 任務名稱: e.target.value }))}
        className="w-64 rounded-lg border border-stone-300 bg-stone-100 px-3 py-2 text-sm text-stone-900 placeholder:text-stone-400 focus:border-amber-400/70 focus:outline-none focus:ring-1 focus:ring-amber-500/30"
        placeholder="輸入任務內容"
      />
    </div>
    <div>
      <label className="mb-1 block text-xs font-semibold text-stone-500">任務類型</label>
      <select
        value={newTaskForm.任務類型}
        onChange={(e) => setNewTaskForm((f) => ({ ...f, 任務類型: e.target.value }))}
        className="min-w-[8rem] rounded-lg border border-stone-300 bg-stone-100 px-3 py-2 text-sm text-stone-900 focus:border-amber-400/70 focus:outline-none focus:ring-1 focus:ring-amber-500/30"
      >
        <option value="">—</option>
        {taskTypeOptions.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    </div>
    <div>
      <label className="mb-1 block text-xs font-semibold text-stone-500">任務負責人</label>
      <select
        value={newTaskForm.任務負責人}
        onChange={(e) => setNewTaskForm((f) => ({ ...f, 任務負責人: e.target.value }))}
        className="w-40 rounded-lg border border-stone-300 bg-stone-100 px-3 py-2 text-sm text-stone-900 focus:border-amber-400/70 focus:outline-none focus:ring-1 focus:ring-amber-500/30"
      >
        <option value="">— 未指定 —</option>
        {employeeUserNames.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
    </div>
    <div>
      <label className="mb-1 block text-xs font-semibold text-stone-500">到期日</label>
      <input
        type="date"
        value={newTaskForm.到期日}
        onChange={(e) => setNewTaskForm((f) => ({ ...f, 到期日: e.target.value }))}
        className="w-44 rounded-lg border border-stone-300 bg-stone-100 px-3 py-2 text-sm text-stone-900 focus:border-amber-400/70 focus:outline-none focus:ring-1 focus:ring-amber-500/30"
      />
    </div>
    <div className="w-full basis-full">
      <label className="mb-1 block text-xs font-semibold text-stone-500">備註</label>
      <textarea
        value={newTaskForm.備註}
        onChange={(e) => setNewTaskForm((f) => ({ ...f, 備註: e.target.value }))}
        rows={2}
        className="w-full min-w-[min(100%,20rem)] rounded-lg border border-stone-300 bg-stone-100 px-3 py-2 text-sm text-stone-900 placeholder:text-stone-400 focus:border-amber-400/70 focus:outline-none focus:ring-1 focus:ring-amber-500/30"
        placeholder="選填"
      />
    </div>
    <div className="flex gap-2">
      <button
        type="submit"
        disabled={addingTask}
        className="rounded-lg bg-amber-500 px-4 py-2 text-sm font-bold text-slate-900 shadow-lg shadow-amber-200/30 transition hover:bg-amber-400 disabled:opacity-60"
      >
        {addingTask ? "新增中…" : "儲存"}
      </button>
      <button
        type="button"
        onClick={() => {
          setAddingTaskFor(null);
          setAddTaskError(null);
          setNewTaskForm({ 任務名稱: "", 任務類型: "", 任務負責人: "", 到期日: "", 備註: "" });
        }}
        className="rounded-lg border border-stone-300 bg-stone-50 px-4 py-2 text-sm font-semibold text-stone-600 transition hover:bg-stone-100"
      >
        取消
      </button>
    </div>
  </form>
) : (
  <button
    type="button"
    onClick={() => {
      setAddingTaskFor(pid);
      setAddTaskError(null);
      setNewTaskForm({ 任務名稱: "", 任務類型: "", 任務負責人: "", 到期日: "", 備註: "" });
    }}
    className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-sm font-semibold text-amber-800 transition hover:bg-amber-100/90"
  >
    + 新增任務
  </button>
)}
      </>
    );
  };

  return (
    <div className="flex min-h-screen flex-col bg-[#faf8f5]">
      <SessionExpiryMonitor active={!!me} onSessionEnd={handleSessionEnd} />
      {/* Logo 獨立頂列（不包在深色側欄內） */}
      {me && tabSections.length > 0 && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-stone-200/90 bg-[#faf8f5] px-4 py-3 md:px-8">
          <Link href="/" className="block min-w-0 max-w-full" onClick={() => setMobileNavOpen(false)}>
            <Image
              src="/logo.png"
              alt="SDH 盛德好"
              width={1257}
              height={174}
              sizes="(max-width: 768px) 100vw, 260px"
              className="h-7 w-auto max-w-[min(100%,260px)] object-contain object-left sm:h-8 md:h-[2.25rem]"
            />
          </Link>
          <button
            type="button"
            className="shrink-0 rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm font-semibold text-stone-800 shadow-sm md:hidden"
            onClick={() => setMobileNavOpen(true)}
            aria-label="開啟選單"
          >
            ☰
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {/* 深色側欄：僅從 Logo 列下方開始（頂天立地至視窗底） */}
        {me && tabSections.length > 0 && (
          <>
            <div
              className={`fixed bottom-0 left-0 right-0 top-14 z-40 bg-stone-900/45 transition-opacity md:hidden ${mobileNavOpen ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0"}`}
              aria-hidden
              onClick={() => setMobileNavOpen(false)}
            />
            <aside
              className={`fixed bottom-0 left-0 top-14 z-50 flex flex-col border-r border-stone-700/90 bg-gradient-to-b from-stone-900 via-stone-900 to-stone-950 text-stone-100 shadow-2xl shadow-black/30 transition-transform duration-200 ease-out md:static md:top-auto md:z-0 md:max-h-none md:min-h-0 md:translate-x-0 md:self-stretch md:shadow-none ${
                mobileNavOpen ? "translate-x-0" : "-translate-x-full md:translate-x-0"
              } ${sidebarCollapsed ? "md:w-[4.25rem]" : "w-[min(100vw,17rem)] md:w-56"}`}
            >
              <div className="flex h-11 shrink-0 items-center justify-end gap-1 border-b border-stone-700/80 px-2">
                <button
                  type="button"
                  className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-full text-stone-400 transition-all duration-150 hover:bg-stone-800/90 hover:text-amber-300 md:inline-flex"
                  onClick={() => setSidebarCollapsed((c) => !c)}
                  aria-label={sidebarCollapsed ? "展開側欄" : "收合側欄"}
                >
                  <span aria-hidden className="text-lg">{sidebarCollapsed ? "»" : "«"}</span>
                </button>
                <button
                  type="button"
                  className="rounded-lg p-2 text-stone-400 transition hover:bg-stone-800 md:hidden"
                  onClick={() => setMobileNavOpen(false)}
                  aria-label="關閉選單"
                >
                  ✕
                </button>
              </div>
              <p className={`px-3 pt-3 text-[10px] font-semibold uppercase tracking-[0.12em] text-stone-500 ${sidebarCollapsed ? "md:hidden" : ""}`}>
                資料區塊
              </p>
              <nav className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2.5 py-3" aria-label="Dashboard 分頁">
                {tabSections.map((sec) => {
                  const label = TABLE_LABELS[sec] ?? sec;
                  return (
                    <button
                      key={sec}
                      type="button"
                      draggable
                      onDragStart={() => setDraggingTab(sec)}
                      onDragEnd={() => setDraggingTab(null)}
                      onDragOver={(e) => {
                        if (!draggingTab || draggingTab === sec) return;
                        e.preventDefault();
                        setTabOrder((prev) => {
                          const current = prev && prev.length ? prev : tabSections;
                          const fromIndex = current.indexOf(draggingTab);
                          const toIndex = current.indexOf(sec);
                          if (fromIndex === -1 || toIndex === -1 || fromIndex === toIndex) return current;
                          const next = [...current];
                          next.splice(fromIndex, 1);
                          next.splice(toIndex, 0, draggingTab);
                          return next;
                        });
                      }}
                      title={sidebarCollapsed ? label : undefined}
                      onClick={() => {
                        setActiveSection(sec);
                        setMobileNavOpen(false);
                      }}
                      className={`relative w-full overflow-hidden rounded-2xl px-3 py-2.5 text-left text-sm font-semibold transition-all duration-150 ease-out before:pointer-events-none before:absolute before:inset-y-2 before:left-0 before:w-1 before:rounded-r-full before:transition-all before:duration-150 before:content-[''] ${
                        activeSection === sec
                          ? "bg-stone-800/95 text-amber-200 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.06)] ring-1 ring-amber-400/35 before:bg-amber-400"
                          : "text-stone-300 ring-1 ring-transparent before:bg-transparent hover:bg-stone-800/70 hover:text-white hover:ring-stone-600/40 hover:shadow-sm"
                      } ${sidebarCollapsed ? "md:px-1.5 md:text-center md:text-[10px] md:leading-tight" : ""}`}
                    >
                      <span className={`block min-w-0 ${sidebarCollapsed ? "md:break-words" : "truncate"}`}>{label}</span>
                    </button>
                  );
                })}
              </nav>
              <div className="shrink-0 space-y-2 border-t border-stone-700/80 px-2.5 py-3">
                {isInvoiceEInvoiceLive() ? (
                  <Link
                    href="/invoice"
                    title={sidebarCollapsed ? "開立發票" : undefined}
                    onClick={() => setMobileNavOpen(false)}
                    className={`relative block w-full overflow-hidden rounded-2xl px-3 py-2.5 text-left text-sm font-semibold text-amber-200 ring-1 ring-amber-400/30 transition-all duration-150 ease-out hover:bg-stone-800/70 hover:text-white ${
                      sidebarCollapsed ? "md:px-1.5 md:text-center md:text-[10px] md:leading-tight" : ""
                    }`}
                  >
                    <span className={`block min-w-0 ${sidebarCollapsed ? "md:break-words" : "truncate"}`}>{sidebarCollapsed ? "開立" : "開立發票"}</span>
                  </Link>
                ) : (
                  <div
                    title={invoiceEInvoiceLockedMessage()}
                    className={`relative block w-full cursor-not-allowed overflow-hidden rounded-2xl px-3 py-2.5 text-left text-sm font-semibold text-stone-500 ring-1 ring-stone-700/60 ${
                      sidebarCollapsed ? "md:px-1.5 md:text-center md:text-[10px] md:leading-tight" : ""
                    }`}
                  >
                    <span className={`block min-w-0 ${sidebarCollapsed ? "md:break-words" : "truncate"}`}>
                      {sidebarCollapsed ? "開立" : `開立發票（${invoiceEInvoiceLaunchLabel()}）`}
                    </span>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setShowChangePassword(true);
                    setChangePasswordError(null);
                    setChangePasswordMessage(null);
                    setChangePasswordForm({ currentPassword: "", newPassword: "", confirmPassword: "" });
                    setMobileNavOpen(false);
                  }}
                  title={sidebarCollapsed ? "修改密碼" : undefined}
                  className={`relative w-full overflow-hidden rounded-2xl px-3 py-2.5 text-left text-sm font-semibold text-stone-300 ring-1 ring-transparent transition-all duration-150 ease-out before:pointer-events-none before:absolute before:inset-y-2 before:left-0 before:w-1 before:rounded-r-full before:bg-transparent before:transition-all before:duration-150 before:content-[''] hover:bg-stone-800/70 hover:text-white hover:ring-stone-600/40 hover:before:bg-amber-400 ${
                    sidebarCollapsed ? "md:px-1.5 md:text-center md:text-[10px] md:leading-tight" : ""
                  }`}
                >
                  <span className={`block min-w-0 ${sidebarCollapsed ? "md:break-words" : "truncate"}`}>{sidebarCollapsed ? "密碼" : "修改密碼"}</span>
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
                  title={sidebarCollapsed ? "登出" : undefined}
                  className={`relative w-full overflow-hidden rounded-2xl px-3 py-2.5 text-left text-sm font-semibold text-stone-300 ring-1 ring-transparent transition-all duration-150 ease-out before:pointer-events-none before:absolute before:inset-y-2 before:left-0 before:w-1 before:rounded-r-full before:bg-transparent before:transition-all before:duration-150 before:content-[''] hover:bg-stone-800/70 hover:text-white hover:ring-stone-600/40 hover:before:bg-amber-400 ${
                    sidebarCollapsed ? "md:px-1.5 md:text-center md:text-[10px] md:leading-tight" : ""
                  }`}
                >
                  <span className={`block min-w-0 ${sidebarCollapsed ? "md:break-words" : "truncate"}`}>{sidebarCollapsed ? "登出" : "登出系統"}</span>
                </button>
              </div>
              <p className={`mt-auto shrink-0 border-t border-stone-700/80 px-3 py-3 text-[10px] leading-relaxed text-stone-500 ${sidebarCollapsed ? "md:hidden" : ""}`}>
                拖曳項目可調整順序。目前：
                <span className="font-semibold text-amber-400">{TABLE_LABELS[activeSection ?? ""] ?? activeSection ?? "—"}</span>
              </p>
            </aside>
          </>
        )}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col p-4 md:p-8">

        {(!me || tabSections.length === 0) && (
          <div className="mb-6 flex min-h-[2rem] items-center border-b border-stone-200/90 pb-4">
            <Link href="/" className="block max-w-full">
              <Image
                src="/logo.png"
                alt="SDH 盛德好"
                width={1257}
                height={174}
                sizes="(max-width: 768px) 100vw, 260px"
                className="h-7 w-auto max-w-[min(100%,260px)] object-contain object-left sm:h-8 md:h-[2.25rem]"
              />
            </Link>
          </div>
        )}

        {(isPreviewMode || previewLoading || previewError) && (
          <div className="mb-4 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950 shadow-sm">
            {previewLoading ? (
              <p className="font-semibold">正在載入使用者視角…</p>
            ) : previewError ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="font-semibold text-red-800">{previewError}</p>
                <button
                  type="button"
                  onClick={endUserPreview}
                  className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-bold text-stone-700 hover:bg-stone-50"
                >
                  關閉
                </button>
              </div>
            ) : previewTarget ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p>
                  <span className="font-bold">正在預覽：</span>
                  {previewTarget.user.name || previewTarget.user.email}
                  <span className="text-amber-800/80">（{previewTarget.user.role}）</span>
                  <span className="ml-2 rounded-md bg-amber-200/80 px-2 py-0.5 text-xs font-bold">唯讀</span>
                  <span className="mt-1 block text-xs text-amber-900/70 sm:mt-0 sm:ml-2 sm:inline">
                    登入身分仍為 {me?.name ?? me?.email}；此畫面僅模擬對方可見範圍。
                  </span>
                </p>
                <button
                  type="button"
                  onClick={endUserPreview}
                  className="rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-stone-800"
                >
                  結束預覽
                </button>
              </div>
            ) : null}
          </div>
        )}

        <header className="mb-8 flex flex-wrap items-center justify-between gap-4 md:mb-10">
          <div>
            <Link href="/" className="text-sm font-medium text-stone-500 transition duration-150 hover:text-amber-800">
              ← 首頁
            </Link>
            <div className="mt-2 border-l-4 border-amber-500/80 pl-4">
              <h1 className="text-2xl font-bold tracking-tight text-stone-900 sm:text-3xl">
                {isPreviewMode
                  ? `${previewTarget?.user.name ?? "使用者"}｜視角預覽`
                  : `${me?.name ?? "總覽"} Dashboard`}
              </h1>
            </div>
            {me && visibleSections.includes("overview") && activeSection !== "overview" && (
              <button
                type="button"
                onClick={() => setActiveSection("overview")}
                className="mt-2 text-left text-sm font-semibold text-amber-800 transition hover:text-amber-700 hover:underline"
              >
                前往總覽
              </button>
            )}
          </div>
        </header>

        {me && tabSections.length > 0 && (
          <div className="min-w-0 flex-1 space-y-10">
            {/* 董事長專用：異動紀錄（稽核中心） */}
            {showAuditTab && activeSection === "audit" && (
              <section className="rounded-2xl border-2 border-amber-200 bg-white/90 p-6 shadow-xl ring-1 ring-amber-500/20">
                <AuditLogPanel />
              </section>
            )}

            {/* 管理者專用：可見性與權限管理分頁內容 */}
            {canEditVisibility && activeSection === "visibility" && (
              <section className="rounded-2xl border-2 border-amber-200 bg-white/90 p-6 shadow-xl ring-1 ring-amber-500/20">
                <h2 className="mb-2 text-xl font-bold tracking-tight text-amber-800">可見性與權限管理</h2>
                <p className="mb-4 text-sm text-stone-500">依序設定：角色管理 → ① 角色可見區塊 → ② 資料可見規則。③ 各帳號可見範圍與視角預覽請至側欄「帳號視角」。</p>
                <p className="mb-4 text-sm text-stone-600">
                  <strong className="text-amber-800">系統設定</strong>（分潤預設、專案類型、
                  <strong className="text-amber-800">專案狀態</strong>
                  、任務類型、專案權限等）在本頁下方「
                  <a href="#dashboard-system-settings" className="font-semibold text-amber-800 underline decoration-amber-300 underline-offset-2 hover:text-amber-700">
                    系統設定
                  </a>
                  」區塊，儲存後寫入 <code className="rounded bg-stone-100 px-1 text-xs">system_config</code>。
                </p>
                <p className="mb-4">
                  <button
                    type="button"
                    onClick={() => setActiveSection("user_perspectives")}
                    className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-sm font-bold text-amber-900 transition hover:bg-amber-100"
                  >
                    前往「帳號視角」管理使用者／老師 →
                  </button>
                </p>

                {/* 如何連結：可收合說明 */}
                <div className="mb-6 rounded-xl border border-stone-200/90 bg-white/90 p-4">
                  <button type="button" onClick={() => setShowHowItWorks((v) => !v)} className="flex w-full items-center justify-between text-left text-sm font-medium text-stone-600 hover:text-amber-800">
                    <span>📋 資料如何連結、存在哪裡（點擊展開）</span>
                    <span className="text-stone-500">{showHowItWorks ? "▼" : "▶"}</span>
                  </button>
                  {showHowItWorks && (
                    <div className="mt-4 space-y-3 border-t border-stone-200/90 pt-4 text-xs text-stone-500">
                      <p><strong className="text-stone-600">角色列表</strong> → 存於 <code className="rounded bg-stone-100 px-1">system_config</code> 的 <code className="rounded bg-stone-100 px-1">roles</code>（陣列）。新增使用者時的角色下拉與這裡一致。</p>
                      <p><strong className="text-stone-600">① 角色可見區塊</strong> → 存於 <code className="rounded bg-stone-100 px-1">system_config</code> 的 <code className="rounded bg-stone-100 px-1">role_visibility</code>。每個角色可勾選資料區塊（不含總覽；總覽分頁與頂部指標在 ③ 依帳號設定）。</p>
                      <p><strong className="text-stone-600">總覽頂部指標</strong> → 在 ③ 勾選「總覽」Table 後，於子欄位勾選（與大總表等相同），存於 <code className="rounded bg-stone-100 px-1">user_visibility.columns.overview</code>；舊資料可能仍在 <code className="rounded bg-stone-100 px-1">overview_kpis</code>。系統並以 <code className="rounded bg-stone-100 px-1">overview_kpi_by_role</code> 作為未細選時的預設。</p>
                      <p><strong className="text-stone-600">② 資料可見規則</strong> → 存於 <code className="rounded bg-stone-100 px-1">visibility_rules</code> 表。勾選的欄位若符合登入者姓名/Email，該列才會顯示（列級過濾）。</p>
                      <p><strong className="text-stone-600">③ 使用者可見範圍</strong> → 側欄「帳號視角」點選帳號設定；存於 <code className="rounded bg-stone-100 px-1">user_visibility</code> 表（依 user_email）。若某使用者有設定，會覆蓋 ①，且可細到「每個 Table 顯示哪些欄位」。</p>
                      <p>
                        <strong className="text-stone-600">下方「系統設定」</strong> → 存於 <code className="rounded bg-stone-100 px-1">system_config</code>：
                        <code className="ml-1 rounded bg-stone-100 px-1">project_types</code>（專案類型）、
                        <code className="rounded bg-stone-100 px-1">project_status_options</code>（大總表專案狀態下拉）、
                        <code className="rounded bg-stone-100 px-1">task_type_options</code>（任務類型下拉），以及分潤與權限等。
                      </p>
                      <p className="text-amber-800">顯示優先順序：③ 有設定 → 用 ③；否則 ① 有該角色設定 → 用 ①；否則用程式預設。</p>
                    </div>
                  )}
                </div>

                <div className="space-y-6">
                  {/* 角色管理：新增/刪除角色，同步到 ① 與新增使用者下拉 */}
                  <div className="rounded-xl border border-stone-200/90 bg-stone-50/90 p-4">
                    <h3 className="mb-3 font-semibold text-amber-800">角色管理</h3>
                    <p className="mb-3 text-xs text-stone-500">此處角色會同步到「① 角色可見區塊」與「新增使用者」的角色下拉。刪除角色前請確認無使用者使用該角色。</p>
                    <div className="mb-3 flex flex-wrap items-center gap-2">
                      {displayRoles.map((role) => (
                        <span key={role} className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white/90 px-3 py-1.5 text-sm text-stone-600">
                          {role}
                          <button
                            type="button"
                            onClick={() => {
                              const next = displayRoles.filter((r) => r !== role);
                              if (next.length === 0) return;
                              setSystemConfig((c) => (c ? { ...c, roles: next } : null));
                            }}
                            className="text-stone-500 hover:text-red-400"
                            title="刪除此角色"
                          >×</button>
                        </span>
                      ))}
                      <input
                        type="text"
                        value={newRoleName}
                        onChange={(e) => setNewRoleName(e.target.value.trim())}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            const v = newRoleName.trim();
                            if (v && !displayRoles.includes(v)) {
                              setSystemConfig((c) => (c ? { ...c, roles: [...(c.roles ?? displayRoles), v] } : null));
                              setNewRoleName("");
                            }
                          }
                        }}
                        placeholder="輸入新角色名稱"
                        className="w-40 rounded-lg border border-stone-300 bg-white/90 px-3 py-1.5 text-sm text-stone-900 placeholder:text-stone-500"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const v = newRoleName.trim();
                          if (!v || displayRoles.includes(v)) return;
                          setSystemConfig((c) => (c ? { ...c, roles: [...(c.roles ?? displayRoles), v] } : null));
                          setNewRoleName("");
                        }}
                        className="rounded-lg bg-amber-100/90 px-3 py-1.5 text-xs font-bold text-amber-800 transition hover:bg-amber-200/60"
                      >
                        新增角色
                      </button>
                    </div>
                    <button
                      type="button"
                      disabled={savingRoles}
                      onClick={async () => {
                        setSavingRoles(true);
                        try {
                          const rolesToSave = systemConfig?.roles ?? displayRoles;
                          const res = await fetch("/api/system-config", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: "roles", value: rolesToSave }) });
                          const data = (await safeResJson(res)) as { ok?: boolean; config?: { roles?: string[]; role_visibility?: Record<string, { sections: string[] }> } };
                          if (res.ok && data.ok && data.config) {
                            setSystemConfig((c) => c ? { ...c, roles: data.config!.roles ?? c.roles } : null);
                            const rv = systemConfig?.role_visibility ?? {};
                            const nextRv: Record<string, { sections: string[] }> = {};
                            for (const role of rolesToSave) {
                              nextRv[role] = rv[role] ?? ROLE_VISIBILITY[role] ?? { sections: ["overview", "tasks"] };
                            }
                            await fetch("/api/system-config", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: "role_visibility", value: nextRv }) });
                            await refreshDashboardData(["systemConfig"]);
                          }
                        } finally {
                          setSavingRoles(false);
                        }
                      }}
                      className="rounded-lg bg-amber-100/90 px-3 py-1.5 text-xs font-bold text-amber-800 transition hover:bg-amber-200/60 disabled:opacity-60"
                    >
                      {savingRoles ? "儲存中" : "儲存角色"}
                    </button>
                  </div>

                  {/* 第1層：角色可見區塊 */}
                  <div className="rounded-xl border border-stone-200/90 bg-stone-50/90 p-4">
                    <div className="mb-3 flex items-center justify-between">
                      <h3 className="font-semibold text-amber-800">① 角色可見區塊</h3>
                      <button
                        type="button"
                        disabled={savingConfig === "role_visibility"}
                        onClick={async () => {
                          setSavingConfig("role_visibility");
                          try {
                            // 儲存時必須帶上「全部角色」並與預設合併，否則只會寫回畫面上有的角色、其他角色會被 DB 覆蓋掉
                            const current = systemConfig?.role_visibility ?? {};
                            const rv: Record<string, { sections: string[] }> = {};
                            for (const role of displayRoles) {
                              const raw = current[role] ?? ROLE_VISIBILITY[role] ?? { sections: ["overview", "tasks"] };
                              const secs = raw.sections ?? [];
                              const rest = secs.filter((s) => s !== "overview");
                              rv[role] = { ...raw, sections: ["overview", ...rest] };
                            }
                            const res = await fetch("/api/system-config", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: "role_visibility", value: rv }) });
                            const data = (await safeResJson(res)) as { ok?: boolean; config?: { role_visibility: Record<string, { sections: string[] }> } };
                            if (res.ok && data.ok && data.config) {
                              setSystemConfig((c) => c ? { ...c, role_visibility: data.config!.role_visibility } : null);
                              await refreshDashboardData(["systemConfig"]);
                            }
                          } catch {}
                          setSavingConfig(null);
                        }}
                        className="rounded-lg bg-amber-100/90 px-3 py-1.5 text-xs font-bold text-amber-800 transition hover:bg-amber-200/60 disabled:opacity-60"
                      >
                        {savingConfig === "role_visibility" ? "儲存中" : "儲存"}
                      </button>
                    </div>
                    <p className="mb-3 text-xs text-stone-500">
                      各角色可進入的資料區塊（不含「總覽」：總覽分頁與頂部指標改由 ③ 依帳號勾選「總覽」及子欄位）。儲存時會自動為每個角色帶入總覽區塊權限。
                    </p>
                    <div className="space-y-2">
                      {displayRoles.map((role) => {
                        const cfg = systemConfig?.role_visibility?.[role] ?? ROLE_VISIBILITY[role] ?? { sections: ["overview", "tasks"] };
                        return [role, cfg] as const;
                      }).map(([role, cfg]) => {
                        const sectionsRaw = cfg?.sections ?? [];
                        const sectionsNoOverview = sectionsRaw.filter((x) => x !== "overview");
                        return (
                        <div key={role} className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                          <span className="w-16 text-xs font-medium text-stone-900">{role}</span>
                          <div className="flex flex-wrap gap-x-2 gap-y-1">
                            {ROLE_SECTION_KEYS_FOR_UI.map((s) => {
                              const checked = sectionsNoOverview.includes(s);
                              return (
                                <label key={s} className="flex cursor-pointer items-center gap-1">
                                  <input type="checkbox" checked={checked} onChange={() => {
                                    const next = checked ? sectionsNoOverview.filter((x) => x !== s) : [...sectionsNoOverview, s];
                                    const merged = ["overview", ...next];
                                    setSystemConfig((c) => {
                                      const base = c ?? { master_payout_defaults: { ...MASTER_PAYOUT_DEFAULTS }, project_types: [...PROJECT_TYPES], role_visibility: {} };
                                      const rv = { ...base.role_visibility, [role]: { ...(typeof cfg === "object" ? cfg : {}), sections: merged } };
                                      return { ...base, role_visibility: rv };
                                    });
                                  }} className="h-3 w-3 rounded border-stone-300 bg-stone-50 text-amber-500" />
                                  <span className="text-xs text-stone-600">{TABLE_LABELS[s] ?? s}</span>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* 第2層：資料可見規則 */}
                  <div className="rounded-xl border border-stone-200/90 bg-stone-50/90 p-4">
                    <div className="mb-3 flex items-center justify-between">
                      <h3 className="font-semibold text-amber-800">② 資料可見規則</h3>
                      <button
                        type="button"
                        disabled={savingVisibilityRules}
                        onClick={async () => {
                          setVisibilityRulesError(null);
                          setSavingVisibilityRules(true);
                          try {
                            /** 每個 table_key 都寫入 DB；缺 key 時以前端畫面為準視為 []，避免只送部分 rules 導致 partners 等未更新仍用舊 match_fields */
                            const fullRules: Record<string, string[]> = {};
                            for (const tk of TABLE_KEYS) {
                              const v = visibilityRules[tk];
                              const arr = Array.isArray(v) ? v : [];
                              fullRules[tk] = arr.map((f) => String(f).trim()).filter(Boolean);
                            }
                            const res = await fetch("/api/visibility-rules", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rules: fullRules }) });
                            const data = (await safeResJson(res)) as { ok?: boolean; error?: string; rules?: Record<string, string[]> };
                            if (!res.ok || !data.ok) { setVisibilityRulesError(data.error ?? "儲存失敗"); setSavingVisibilityRules(false); return; }
                            setVisibilityRules(data.rules ?? fullRules);
                          } catch (err) { setVisibilityRulesError(err instanceof Error ? err.message : "儲存失敗"); }
                          setSavingVisibilityRules(false);
                        }}
                        className="rounded-lg bg-amber-100/90 px-3 py-1.5 text-xs font-bold text-amber-800 transition hover:bg-amber-200/60 disabled:opacity-60"
                      >
                        {savingVisibilityRules ? "儲存中" : "儲存"}
                      </button>
                    </div>
                    <p className="mb-4 text-xs text-stone-500">勾選的欄位若符合登入者姓名/Email，該列會顯示（OR 邏輯）</p>
                    {visibilityRulesError && <p className="mb-3 text-xs text-amber-800">{visibilityRulesError}</p>}
                    <div className="space-y-5">
                      {TABLE_KEYS.filter((k) => k !== "overview").map((tableKey) => {
                        const cols = TABLE_COLUMNS[tableKey] ?? [];
                        const selected = visibilityRules[tableKey] ?? [];
                        return (
                          <div key={tableKey} className="rounded-lg border border-stone-200/70 bg-stone-50/95 p-3">
                            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                              <p className="text-xs font-semibold uppercase tracking-wider text-amber-800">{TABLE_LABELS[tableKey] ?? tableKey}</p>
                              {tableKey === "partners" && (
                                <button
                                  type="button"
                                  disabled={savingVisibilityRules}
                                  className="rounded border border-stone-200 bg-stone-50 px-2 py-1 text-[10px] font-semibold text-stone-500 transition hover:bg-stone-100 hover:text-amber-800 disabled:opacity-50"
                                  onClick={async () => {
                                    setVisibilityRulesError(null);
                                    setSavingVisibilityRules(true);
                                    try {
                                      const fullRules: Record<string, string[]> = {};
                                      for (const tk of TABLE_KEYS) {
                                        if (tk === "partners") {
                                          fullRules[tk] = [];
                                          continue;
                                        }
                                        const v = visibilityRules[tk];
                                        const arr = Array.isArray(v) ? v : [];
                                        fullRules[tk] = arr.map((f) => String(f).trim()).filter(Boolean);
                                      }
                                      const res = await fetch("/api/visibility-rules", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rules: fullRules }) });
                                      const data = (await safeResJson(res)) as { ok?: boolean; error?: string; rules?: Record<string, string[]> };
                                      if (!res.ok || !data.ok) {
                                        setVisibilityRulesError(data.error ?? "儲存失敗");
                                        setSavingVisibilityRules(false);
                                        return;
                                      }
                                      setVisibilityRules(data.rules ?? fullRules);
                                    } catch (err) {
                                      setVisibilityRulesError(err instanceof Error ? err.message : "儲存失敗");
                                    }
                                    setSavingVisibilityRules(false);
                                  }}
                                >
                                  合作夥伴改為全部顯示（不篩選）
                                </button>
                              )}
                            </div>
                            <div className="flex flex-wrap gap-x-4 gap-y-2">
                              {cols.map(({ key, label }) => (
                                <label key={key} className="flex cursor-pointer items-center gap-1.5">
                                  <input type="checkbox" checked={selected.includes(key)} onChange={(e) => setVisibilityRules((p) => ({ ...p, [tableKey]: e.target.checked ? [...(p[tableKey] ?? []), key] : (p[tableKey] ?? []).filter((f) => f !== key) }))} className="h-3.5 w-3.5 rounded border-stone-300 bg-stone-50 text-amber-500" />
                                  <span className="text-xs text-stone-600">{label}</span>
                                </label>
                              ))}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* 第3層：已移至側欄「帳號視角」 */}
                  <div className="rounded-xl border border-dashed border-amber-200 bg-amber-50/40 p-4">
                    <h3 className="mb-1 font-semibold text-amber-800">③ 使用者可見範圍</h3>
                    <p className="mb-3 text-xs text-stone-500">
                      已獨立至側欄「帳號視角」：可依「使用者視角／老師視角」分類瀏覽、搜尋帳號，並編輯可見欄位或開啟預覽。
                    </p>
                    <button
                      type="button"
                      onClick={() => setActiveSection("user_perspectives")}
                      className="rounded-lg bg-amber-100/90 px-3 py-1.5 text-xs font-bold text-amber-800 transition hover:bg-amber-200/60"
                    >
                      開啟帳號視角
                    </button>
                  </div>
                </div>
              </section>
            )}

            {/* 帳號視角：使用者／老師分頁 + 搜尋 */}
            {canEditVisibility && activeSection === "user_perspectives" && (
              <section className="rounded-2xl border border-stone-200/90 bg-white/90 p-4 shadow-xl ring-1 ring-amber-100/60 sm:p-6">
                <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-xl font-bold tracking-tight text-stone-900">帳號視角</h2>
                    <p className="mt-1 text-sm text-stone-500">
                      點選列可編輯基本資料、重設密碼或設定各 Table 可見欄位；右側按鈕可開啟對應視角預覽。
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setCreateUserForm({
                        email: "",
                        name: "",
                        password: "",
                        role:
                          userPerspectiveKind === "kol"
                            ? "KOL"
                            : displayRoles.includes("經紀人")
                              ? "經紀人"
                              : (displayRoles[0] ?? "經紀人"),
                        dept: "",
                        scope: "",
                        直屬主管: "",
                      });
                      setCreateUserError(null);
                      setShowCreateUser(true);
                    }}
                    className="rounded-xl bg-amber-500 px-4 py-2 text-sm font-bold text-slate-900 shadow-sm transition hover:bg-amber-400"
                  >
                    新增使用者
                  </button>
                </div>

                <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex rounded-xl border border-stone-200 bg-stone-50 p-1">
                    <button
                      type="button"
                      onClick={() => setUserPerspectiveKind("staff")}
                      className={`rounded-lg px-3.5 py-2 text-xs font-bold transition ${
                        userPerspectiveKind === "staff"
                          ? "bg-amber-500 text-slate-900 shadow-sm"
                          : "text-stone-600 hover:bg-white hover:text-stone-900"
                      }`}
                    >
                      使用者視角
                      <span className="ml-1.5 tabular-nums opacity-70">
                        ({users.filter((u) => String(u.role ?? "").trim() !== "KOL").length})
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setUserPerspectiveKind("kol")}
                      className={`rounded-lg px-3.5 py-2 text-xs font-bold transition ${
                        userPerspectiveKind === "kol"
                          ? "bg-amber-500 text-slate-900 shadow-sm"
                          : "text-stone-600 hover:bg-white hover:text-stone-900"
                      }`}
                    >
                      老師視角
                      <span className="ml-1.5 tabular-nums opacity-70">
                        ({users.filter((u) => String(u.role ?? "").trim() === "KOL").length})
                      </span>
                    </button>
                  </div>
                  <div className="relative w-full sm:w-72">
                    <input
                      type="search"
                      value={userPerspectiveSearch}
                      onChange={(e) => setUserPerspectiveSearch(e.target.value)}
                      placeholder="搜尋姓名、Email、角色、部門…"
                      className="w-full rounded-full border border-stone-200 bg-stone-50 px-3.5 py-2 text-sm text-stone-800 placeholder:text-stone-400 focus:border-amber-500/60 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="overflow-hidden rounded-xl border border-stone-200/90">
                  <table className="min-w-full divide-y divide-stone-200">
                    <thead className="bg-stone-100">
                      <tr>
                        <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-amber-800">Email</th>
                        <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-stone-600">姓名</th>
                        <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-stone-600">角色</th>
                        <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-stone-600">部門</th>
                        <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-stone-600">視角</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-200 bg-white">
                      {perspectiveUsers.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="px-4 py-10 text-center text-sm text-stone-500">
                            {userPerspectiveSearch.trim()
                              ? "沒有符合搜尋的帳號"
                              : userPerspectiveKind === "kol"
                                ? "目前沒有老師（KOL）帳號"
                                : "目前沒有一般使用者帳號"}
                          </td>
                        </tr>
                      ) : (
                        perspectiveUsers.map((user, rowIndex) => {
                          const isKol = String(user.role ?? "").trim() === "KOL";
                          const rowBg = rowIndex % 2 === 1 ? "bg-amber-50/40" : "bg-white";
                          return (
                            <tr
                              key={user.email}
                              className={`cursor-pointer transition ${rowBg} hover:bg-amber-50`}
                              onClick={() => setSelectedUserForVisibility(user)}
                            >
                              <td className="whitespace-nowrap px-4 py-3 text-sm font-medium text-stone-900">{user.email}</td>
                              <td className="whitespace-nowrap px-4 py-3 text-sm font-medium text-stone-900">{user.name}</td>
                              <td className="whitespace-nowrap px-4 py-3 text-sm text-stone-600">{user.role}</td>
                              <td className="whitespace-nowrap px-4 py-3 text-sm text-stone-600">{user.dept}</td>
                              <td className="whitespace-nowrap px-4 py-3 text-sm">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openUserPreview(user);
                                  }}
                                  className="rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-xs font-bold text-amber-900 transition hover:bg-amber-100"
                                >
                                  {isKol ? "老師視角" : "使用者視角"}
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

        {activeSection === "schedule" && <ScheduleBoard canEdit={canMutate} />}

        {activeSection === "production" && <ProductionCaseApp embedded />}

        {/* 總覽：與我有關的進行中專案 + 指派給我的任務；董事長可切全公司 */}
        {activeSection === "overview" && (
          <section className="rounded-3xl border border-stone-200/80 bg-gradient-to-br from-white via-white to-amber-50/40 p-4 shadow-lg shadow-stone-300/40 ring-1 ring-amber-100/50 sm:p-6">
            <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="border-l-4 border-amber-500 pl-4">
                <h2 className="text-xl font-bold tracking-tight text-stone-900">總覽</h2>
                <p className="mt-1 text-sm text-stone-500">
                  {overviewDirectorCompanyView
                    ? "顯示可見範圍內的進行中專案與未完成任務（全公司視角，仍遵守②列級規則）。"
                    : "進行中且與您相關的專案，以及負責人為您的未完成任務。"}
                </p>
              </div>
              {isChairman && (
                <div className="flex shrink-0 rounded-xl border border-stone-200 bg-amber-50/90 p-1">
                  <button
                    type="button"
                    onClick={() => setOverviewScope("mine")}
                    className={`rounded-lg px-3 py-2 text-xs font-semibold transition ${
                      overviewScope === "mine" ? "bg-amber-500 text-slate-900 shadow shadow-amber-200/40" : "text-stone-500 hover:text-stone-900"
                    }`}
                  >
                    與我有關
                  </button>
                  <button
                    type="button"
                    onClick={() => setOverviewScope("company")}
                    className={`rounded-lg px-3 py-2 text-xs font-semibold transition ${
                      overviewScope === "company" ? "bg-amber-500 text-slate-900 shadow shadow-amber-200/40" : "text-stone-500 hover:text-stone-900"
                    }`}
                  >
                    全公司
                  </button>
                </div>
              )}
            </div>

            {visibleOverviewKpiKeys.length > 0 && overviewKpiMetrics && (
              <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                {visibleOverviewKpiKeys.map((k) => (
                  <div
                    key={k}
                    className="rounded-2xl border border-stone-200/70 bg-white/95 px-3 py-3 shadow-md shadow-stone-200/50 ring-1 ring-amber-100/40 transition-all duration-150 hover:-translate-y-0.5 hover:shadow-lg hover:shadow-amber-200/40 sm:px-4"
                  >
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-stone-500">
                      {OVERVIEW_KPI_LABELS[k]}
                    </p>
                    <p className="mt-1.5 text-lg font-bold tabular-nums text-stone-900 sm:text-xl">
                      {k === "projectCount" && overviewKpiMetrics.projectCount}
                      {k === "pendingTasks" && overviewKpiMetrics.pendingTasks}
                      {k === "totalRevenue" && formatAmount(String(Math.round(overviewKpiMetrics.totalRevenue)))}
                      {k === "totalCost" && formatAmount(String(Math.round(overviewKpiMetrics.totalCost)))}
                      {k === "grossMargin" &&
                        (overviewKpiMetrics.grossMarginPct != null
                          ? `${overviewKpiMetrics.grossMarginPct.toFixed(1)}%`
                          : "—")}
                    </p>
                    {k === "totalCost" ? (
                      <p className="mt-0.5 text-[10px] leading-snug text-stone-500">含額外成本、KOL 費用與所有人分潤</p>
                    ) : null}
                  </div>
                ))}
              </div>
            )}

            <div className="grid gap-6 lg:grid-cols-2">
              <div className="min-w-0 rounded-2xl border border-stone-200/80 bg-white/95 p-4 shadow-sm shadow-stone-200/50 ring-1 ring-stone-100/80">
                <h3 className="mb-1 text-sm font-bold text-amber-800">
                  {overviewDirectorCompanyView ? "進行中專案" : "與我相關的進行中專案"}
                </h3>
                {!overviewDirectorCompanyView && (
                  <p className="mb-3 text-[11px] leading-relaxed text-stone-500">
                    專案需為進行中，且您在 BDPM／引薦人／管理員／執行管理員／KOL 名稱欄位之一與登入姓名或 Email 相符，或您有被指派的任務隸屬該專案。滑鼠移到專案名稱可看摘要，點列可開啟詳情。
                  </p>
                )}
                {overviewDirectorCompanyView && (
                  <p className="mb-3 text-[11px] leading-relaxed text-stone-500">
                    滑鼠移到專案名稱可看摘要，點列可開啟詳情。
                  </p>
                )}
                {overviewProjectRows.length === 0 ? (
                  <p className="py-6 text-center text-sm text-stone-500">目前沒有符合條件的專案</p>
                ) : (
                  <div className="max-h-[min(24rem,50vh)] overflow-auto rounded-lg border border-stone-200/90">
                    <table className="min-w-full divide-y divide-stone-200 text-left text-sm">
                      <thead className="sticky top-0 z-10 bg-[#fffefb]/95">
                        <tr>
                          <th className="px-3 py-2 text-xs font-bold uppercase tracking-wider text-amber-800">專案名稱</th>
                          <th className="px-3 py-2 text-xs font-bold uppercase tracking-wider text-stone-600">狀態</th>
                          <th className="px-3 py-2 text-xs font-bold uppercase tracking-wider text-stone-600">專案ID</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-200">
                        {overviewProjectRows.map((row) => {
                          const name = String(row.專案名稱 ?? "").trim() || "—";
                          const content = String(row.專案內容 ?? "").trim();
                          const note = String(row.備註 ?? "").trim();
                          const teacherNote = String(row.老師備註 ?? "").trim();
                          return (
                            <tr
                              key={row.id || row.專案ID}
                              className="cursor-pointer bg-amber-50/40 transition hover:bg-amber-50/80"
                              onClick={() => {
                                setSelectedMaster(row);
                                setIsEditingMaster(false);
                                setSaveMasterError(null);
                              }}
                            >
                              <td className="min-w-[12rem] max-w-[20rem] px-3 py-2 font-medium text-stone-900">
                                <OverviewHoverSummary
                                  title={name}
                                  subtitle={String(row.專案ID ?? "")}
                                  fields={[
                                    { label: "狀態", value: String(row.專案狀態 ?? "").trim() || "—" },
                                    { label: "KOL", value: String(row.KOL名稱 ?? "").trim() || "—" },
                                    { label: "廠商", value: String(row.廠商名稱 ?? "").trim() || "—" },
                                    {
                                      label: "開案日",
                                      value: String(row.開案日期 ?? "").trim().slice(0, 10) || "—",
                                    },
                                  ]}
                                  body={[
                                    { label: "專案內容", value: content },
                                    { label: "備註", value: note },
                                    { label: "給老師的備註", value: teacherNote },
                                  ]}
                                  className="w-full"
                                >
                                  <span className="block break-words whitespace-normal leading-snug underline decoration-amber-200/80 decoration-dotted underline-offset-2">
                                    {name}
                                  </span>
                                </OverviewHoverSummary>
                              </td>
                              <td className="whitespace-nowrap px-3 py-2 text-stone-600">{row.專案狀態 ?? "—"}</td>
                              <td className="whitespace-nowrap px-3 py-2 text-stone-500" title={row.專案ID ?? ""}>
                                {row.專案ID ? "SDH-…" : "—"}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="min-w-0 rounded-2xl border border-stone-200/80 bg-white/95 p-4 shadow-sm shadow-stone-200/50 ring-1 ring-stone-100/80">
                <h3 className="mb-1 text-sm font-bold text-amber-800">
                  {overviewDirectorCompanyView ? "未完成任務" : "指派給我的任務"}
                </h3>
                <p className="mb-3 text-[11px] text-stone-500">
                  以「任務負責人」等於您的姓名或 Email 為準。滑鼠移到任務名稱可看摘要，點列可開啟詳情。
                </p>
                {overviewTaskRows.length === 0 ? (
                  <p className="py-6 text-center text-sm text-stone-500">目前沒有符合條件的任務</p>
                ) : (
                  <div className="max-h-[min(24rem,50vh)] overflow-auto rounded-lg border border-stone-200/90">
                    <table className="min-w-full divide-y divide-stone-200 text-left text-sm">
                      <thead className="sticky top-0 z-10 bg-[#fffefb]/95">
                        <tr>
                          <th className="px-3 py-2 text-xs font-bold uppercase tracking-wider text-amber-800">任務</th>
                          <th className="px-3 py-2 text-xs font-bold uppercase tracking-wider text-stone-600">專案</th>
                          <th className="px-3 py-2 text-xs font-bold uppercase tracking-wider text-stone-600">任務類型</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-200">
                        {overviewTaskRows.map((t, i) => {
                          const taskTitle = String(t.任務 ?? "").trim() || "—";
                          const projectLabel = String(t.專案名稱 ?? t.專案ID ?? "").trim() || "—";
                          const note = String(t.備註 ?? "").trim();
                          return (
                            <tr
                              key={t.任務ID ?? `${t.專案ID}-${i}`}
                              className="cursor-pointer bg-amber-50/40 transition hover:bg-amber-50/80"
                              onClick={() => setSelectedTask(t)}
                            >
                              <td className="max-w-[9rem] px-3 py-2 font-medium text-stone-900">
                                <OverviewHoverSummary
                                  title={taskTitle}
                                  subtitle={projectLabel}
                                  fields={[
                                    { label: "任務類型", value: String(t.任務類型 ?? "").trim() || "—" },
                                    { label: "負責人", value: String(t.任務負責人 ?? "").trim() || "—" },
                                    {
                                      label: "到期日",
                                      value: formatTaskDueYmd(t.到期日),
                                    },
                                    {
                                      label: "專案ID",
                                      value: String(t.專案ID ?? "").trim() || "—",
                                    },
                                  ]}
                                  body={[{ label: "備註", value: note }]}
                                  className="w-full"
                                >
                                  <span className="block truncate underline decoration-amber-200/80 decoration-dotted underline-offset-2">
                                    {taskTitle}
                                  </span>
                                </OverviewHoverSummary>
                              </td>
                              <td className="min-w-[10rem] max-w-[18rem] break-words whitespace-normal px-3 py-2 leading-snug text-stone-500" title={projectLabel}>
                                {projectLabel}
                              </td>
                              <td className="whitespace-nowrap px-3 py-2 text-stone-600">{t.任務類型 ?? "—"}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          </section>
        )}

        {/* 大總表 */}
        {activeSection === "master" && (
          <section className="rounded-2xl bg-transparent p-0">
            <div className="mb-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-xl font-bold tracking-tight text-stone-900">大總表</h2>
              <div className="flex flex-wrap items-center gap-3">
                <Link
                  href="/meeting"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center rounded-full border border-stone-300 bg-white px-4 py-2 text-xs font-bold text-stone-800 shadow-sm transition hover:border-amber-300 hover:bg-amber-50/80"
                >
                  週一晨會視圖
                </Link>
                {canMutate && (
                <button
                  type="button"
                  onClick={() => openCreateMasterBlank()}
                  className="rounded-xl bg-amber-500 px-4 py-2.5 text-sm font-bold text-slate-900 shadow-lg shadow-amber-200/30 transition hover:bg-amber-400"
                >
                  新增專案
                </button>
                )}
              </div>
              </div>
              <div className="mt-4 rounded-2xl border border-stone-200/90 bg-gradient-to-br from-stone-50 to-white p-3">
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setMasterLifecycleTab("in_progress")}
                    className={`group min-w-[7rem] rounded-xl border px-3 py-2 text-left text-xs transition cursor-pointer ${
                      masterLifecycleTab === "in_progress"
                        ? "border-amber-300 bg-amber-50 shadow-sm ring-2 ring-amber-200/70"
                        : "border-stone-200 bg-white hover:-translate-y-0.5 hover:border-amber-200 hover:shadow-sm"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <div className="font-semibold text-stone-700">進行中</div>
                      <span className="text-[10px] text-stone-400 group-hover:text-amber-600">點選</span>
                    </div>
                    <div className="mt-0.5 text-lg font-bold tabular-nums text-stone-900">{masterLifecycleCounts.active}</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setMasterLifecycleTab("closed")}
                    className={`group min-w-[7rem] rounded-xl border px-3 py-2 text-left text-xs transition cursor-pointer ${
                      masterLifecycleTab === "closed"
                        ? "border-amber-300 bg-amber-50 shadow-sm ring-2 ring-amber-200/70"
                        : "border-stone-200 bg-white hover:-translate-y-0.5 hover:border-amber-200 hover:shadow-sm"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <div className="font-semibold text-stone-700">已結案</div>
                      <span className="text-[10px] text-stone-400 group-hover:text-amber-600">點選</span>
                    </div>
                    <div className="mt-0.5 text-lg font-bold tabular-nums text-stone-900">{masterLifecycleCounts.closed}</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setMasterLongTermFilter((prev) => (prev === "long_term_only" ? "all" : "long_term_only"))}
                    className={`group min-w-[7rem] rounded-xl border px-3 py-2 text-left text-xs transition cursor-pointer ${
                      masterLongTermFilter === "long_term_only"
                        ? "border-amber-300 bg-amber-50 shadow-sm ring-2 ring-amber-200/70"
                        : "border-stone-200 bg-white hover:-translate-y-0.5 hover:border-amber-200 hover:shadow-sm"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <div className="font-semibold text-stone-700">僅長期案</div>
                      <span className="text-[10px] text-stone-400 group-hover:text-amber-600">切換</span>
                    </div>
                    <div className="mt-0.5 text-lg font-bold tabular-nums text-stone-900">{masterLongTermCounts.longTermOnly}</div>
                  </button>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-stone-200/80 pt-3">
                  <span className="text-[11px] font-semibold text-stone-500">建立時間排序</span>
                  <button
                    type="button"
                    onClick={() => setMasterCreatedSortDirection("desc")}
                    className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                      masterCreatedSortDirection === "desc"
                        ? "bg-amber-500 text-slate-900 shadow-sm ring-1 ring-amber-400/80"
                        : "border border-stone-200 bg-white text-stone-600 hover:bg-amber-50"
                    }`}
                  >
                    新到舊
                  </button>
                  <button
                    type="button"
                    onClick={() => setMasterCreatedSortDirection("asc")}
                    className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                      masterCreatedSortDirection === "asc"
                        ? "bg-amber-500 text-slate-900 shadow-sm ring-1 ring-amber-400/80"
                        : "border border-stone-200 bg-white text-stone-600 hover:bg-amber-50"
                    }`}
                  >
                    舊到新
                  </button>
                </div>
                <p className="mt-2 text-[11px] text-stone-500">點選卡片可切換狀態；「僅長期案」為開關式篩選。</p>
              </div>
              {masterLifecycleTab === "closed" && (
                <p className="mt-2 max-w-3xl text-xs text-stone-500">
                  以下為已結案專案，僅供查詢與歷史紀錄；若要處理進行中工作請切換「進行中」。子案跟母案歸屬：母案未結案時，已結案子案仍留在「進行中」；母案已結案時，未結案子案一併出現在此。
                </p>
              )}
              {masterLongTermFilter === "long_term_only" && (
                <p className="mt-2 max-w-3xl text-xs text-stone-500">
                  以下為目前分頁中已標記為長期案的專案，適合定期請款追蹤。
                </p>
              )}
              <div className="mt-3 flex flex-wrap gap-2 border-b border-stone-200/80 pb-3" role="tablist" aria-label="依專案類型篩選">
                {masterSubTabOptions.map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={masterSubTab === tab}
                    onClick={() => setMasterSubTab(tab)}
                    className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                      masterSubTab === tab
                        ? "bg-amber-500 text-slate-900 shadow-sm ring-1 ring-amber-400/80"
                        : "border border-transparent bg-stone-100/90 text-stone-600 hover:border-stone-200 hover:bg-amber-50/90"
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>
              {masterFilteredListHasBothPayoutModes && masterSubTab === "全部" && masterTabFilteredList.length > 0 && (
                <p className="mt-2 max-w-3xl text-xs text-stone-500">
                  「全部」分頁若同時含製作/活動與廣告業配／團購專案，會顯示兩組分潤角色欄；切到單一專案類型分頁即可只顯示對應欄位。
                </p>
              )}
              {inlineStatusError && (
                <p className="mt-2 rounded-lg bg-amber-100/90 px-3 py-2 text-xs font-medium text-amber-800">{inlineStatusError}</p>
              )}
            </div>
            <div className="grid items-start gap-4 lg:grid-cols-[minmax(260px,360px)_minmax(0,1fr)]">
              <div className="min-w-0">
                <div className="mb-2 flex items-center justify-between px-1">
                  <p className="text-sm font-semibold text-stone-800">案件列表</p>
                  <p className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-amber-900">
                    {searchedMasterList.length} 件
                  </p>
                </div>
                <input
                  type="search"
                  value={masterSearch}
                  onChange={(e) => setMasterSearch(e.target.value)}
                  placeholder="搜尋專案ID、名稱、KOL、廠商…"
                  className="mb-2 w-full rounded-xl border border-amber-100 bg-white px-3 py-2 text-sm text-stone-800 placeholder:text-stone-400 shadow-sm focus:border-emerald-500/50 focus:outline-none focus:ring-2 focus:ring-emerald-500/10"
                />
                <div className="max-h-[calc(100vh-16rem)] space-y-2.5 overflow-y-auto pr-1">
                  {filteredMasterList.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-stone-200 bg-white px-4 py-8 text-center text-sm font-medium text-stone-500">
                        尚無大總表資料，請點「新增專案」建立第一筆
                    </div>
                  ) : masterLifecycleBaseList.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-stone-200 bg-white px-4 py-8 text-center text-sm font-medium text-stone-500">
                        {masterLifecycleTab === "in_progress"
                          ? "目前沒有進行中的專案。將專案狀態改為結案／完成等狀態後，該筆會出現在「已結案」。"
                          : "目前沒有已結案的專案。"}
                    </div>
                  ) : masterLongTermFilteredList.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-stone-200 bg-white px-4 py-8 text-center text-sm font-medium text-stone-500">
                        目前分頁沒有符合「僅長期案」的專案，請切回「全部」或到專案詳情勾選「長期案」。
                    </div>
                  ) : masterTabFilteredList.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-stone-200 bg-white px-4 py-8 text-center text-sm font-medium text-stone-500">
                        此專案類型在目前區間尚無資料，請切換上方「專案類型」或新增專案
                    </div>
                  ) : searchedMasterList.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-stone-200 bg-white px-4 py-8 text-center text-sm font-medium text-stone-500">
                        沒有符合搜尋結果
                    </div>
                  ) : (
                    visibleMasterDisplayItems.map(({ row, depth }) => {
                      const pid = String(row.專案ID ?? "").trim();
                      const pidKey = pid.toLowerCase();
                      return (
                        <MasterCaseCard
                          key={`${depth}-${row.id ?? pid}`}
                          row={row}
                          depth={depth}
                          selected={selectedMasterProjectId === pid}
                          taskActive={selectedMasterProjectId === pid && masterDetailPane === "tasks"}
                          openTaskCount={openTaskCountByProjectId.get(pidKey) ?? 0}
                          childCount={(masterChildrenByParentId.get(pid) ?? []).length}
                          treeOpen={expandedMasterTreeIdSet.has(pid)}
                          statusOptions={projectStatusOptions}
                          statusSaving={inlineStatusSavingId === String(row.id ?? "").trim()}
                          onSelectProject={selectMasterProjectFromCard}
                          onSelectTasks={selectMasterTasksFromCard}
                          onToggleTree={toggleMasterTreeFromCard}
                          onStatusChange={changeMasterStatusFromCard}
                        />
                      );
                    })
                  )}
                </div>
              </div>
              <div
                id="master-detail-dock"
                ref={setMasterDetailHost}
                className="sticky top-4 min-h-[28rem] min-w-0"
              >
                {!selectedMaster ? (
                  <div className="rounded-2xl border border-dashed border-emerald-200 bg-gradient-to-br from-emerald-50/80 via-white to-amber-50/60 p-6">
                    <p className="text-sm font-semibold text-emerald-900">選左邊的專案</p>
                    <p className="mt-2 text-sm leading-relaxed text-stone-500">點一張卡片看這個專案。點卡片上的「任務」則直接看任務。</p>
                  </div>
                ) : null}
              </div>
            </div>
            {searchedMasterList.length > visibleMasterRows.length && (
              <p className="mt-2 text-right text-xs text-stone-500">載入中 {visibleMasterRows.length} / {searchedMasterList.length}</p>
            )}
          </section>
        )}

        {/* 系統設定（董事長/管理者）- 分潤、專案類型、Table 參考：改為只在「可見性與權限」分頁中顯示 */}
        {canEditVisibility && activeSection === "visibility" && (
          <section id="dashboard-system-settings" className="scroll-mt-6 rounded-2xl border border-stone-200/90 bg-white/90 p-6 shadow-xl ring-1 ring-amber-100/60">
            <h2 className="mb-1 text-xl font-bold tracking-tight text-stone-900">系統設定</h2>
            <p className="mb-4 text-sm text-stone-500">分潤成數、專案類型、專案狀態等，修改後點擊儲存即可生效</p>

            <div className="space-y-6">
              {/* 分潤成數預設 */}
              <div className="rounded-xl border border-stone-200/90 bg-stone-50/90 p-4">
                <div className="mb-4 flex items-center justify-between">
                  <h3 className="font-semibold text-amber-800">分潤成數預設</h3>
                  <button
                    type="button"
                    disabled={savingConfig === "payout"}
                    onClick={async () => {
                      setSavingConfig("payout");
                      setConfigSaveNotice(null);
                      try {
                        const res = await fetch("/api/system-config", {
                          method: "PUT",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ key: "master_payout_defaults", value: payoutDefaults }),
                        });
                        const data = (await safeResJson(res)) as {
                          ok?: boolean;
                          error?: string;
                          config?: { master_payout_defaults: Record<string, string> };
                          payoutSyncQueued?: boolean;
                        };
                        if (res.ok && data.ok && data.config) {
                          setSystemConfig((c) =>
                            c ? { ...c, master_payout_defaults: data.config!.master_payout_defaults } : null
                          );
                          if (data.payoutSyncQueued) {
                            setConfigSaveNotice("已儲存。全專案分潤表正在背景重算，約數十秒後請重新整理分潤表。");
                            void refreshDashboardData(["systemConfig"]);
                            window.setTimeout(() => {
                              void refreshDashboardData(["payout", "finance"]);
                            }, 8000);
                          } else {
                            await refreshDashboardData(["systemConfig", "master", "payout", "finance"]);
                          }
                        } else {
                          setConfigSaveNotice(String(data.error ?? "儲存失敗"));
                        }
                      } catch {
                        setConfigSaveNotice("儲存失敗，請稍後再試");
                      } finally {
                        setSavingConfig(null);
                      }
                    }}
                    className="rounded-lg bg-amber-100/90 px-3 py-1.5 text-xs font-bold text-amber-800 transition hover:bg-amber-200/60 disabled:opacity-60"
                  >
                    {savingConfig === "payout" ? "儲存中" : "儲存"}
                  </button>
                </div>
                {configSaveNotice && savingConfig !== "payout" && (
                  <p className="mb-3 rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-900">{configSaveNotice}</p>
                )}
                <div className="space-y-4">
                  <div>
                    <p className="mb-2 text-xs font-medium text-stone-500">分潤模式 A（製作案、活動案）</p>
                    <div className="flex flex-wrap gap-x-6 gap-y-2">
                      {(["專案BDPM分潤成數", "專案引薦人分潤成數", "專案管理員分潤成數", "執行管理員分潤成數"] as const).map((k) => (
                        <div key={k} className="flex items-center gap-2">
                          <span className="text-xs text-stone-500">{k}</span>
                          <input
                            type="text"
                            value={payoutDefaults[k] ?? ""}
                            onChange={(e) => setSystemConfig((c) => {
                              const base = c ?? { master_payout_defaults: { ...MASTER_PAYOUT_DEFAULTS }, project_types: [...PROJECT_TYPES], role_visibility: {} };
                              return { ...base, master_payout_defaults: { ...base.master_payout_defaults, [k]: e.target.value } };
                            })}
                            className="w-16 rounded border border-stone-300 bg-stone-50 px-2 py-1 text-xs text-stone-900 focus:border-amber-400/70 focus:outline-none"
                            placeholder="10%"
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                  <div>
                    <p className="mb-2 text-xs font-medium text-stone-500">分潤模式 B（廣告案）</p>
                    <div className="flex flex-wrap gap-x-6 gap-y-2">
                      {(["專案開發人分潤成數", "經紀人分潤成數", "主管分潤成數", "KOL開發者分潤成數"] as const).map((k) => (
                        <div key={k} className="flex items-center gap-2">
                          <span className="text-xs text-stone-500">{MASTER_PAYOUT_MODE_B_CONFIG_LABELS[k] ?? k}</span>
                          <input
                            type="text"
                            value={payoutDefaults[k] ?? ""}
                            onChange={(e) => setSystemConfig((c) => {
                              const base = c ?? { master_payout_defaults: { ...MASTER_PAYOUT_DEFAULTS }, project_types: [...PROJECT_TYPES], role_visibility: {} };
                              return { ...base, master_payout_defaults: { ...base.master_payout_defaults, [k]: e.target.value } };
                            })}
                            className="w-16 rounded border border-stone-300 bg-stone-50 px-2 py-1 text-xs text-stone-900 focus:border-amber-400/70 focus:outline-none"
                            placeholder="2.5%"
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              {/* 分潤規則：同專案同一人只保留最高成數 */}
              <div className="rounded-xl border border-stone-200/90 bg-stone-50/90 p-4">
                <h3 className="font-semibold text-amber-800">分潤規則</h3>
                <p className="mt-2 text-sm text-stone-600">
                  同一專案內，若同一人擔任多個分潤角色，系統會自動只保留
                  <strong className="text-stone-800">分潤成數最高</strong>的那一筆（成數相同則取金額較大者）。
                  分潤金額以<strong className="text-stone-800">專案營收</strong>（未填則用專案總金額未稅）× 分潤成數計算；與發票金額無關，請每個專案各開一張發票。
                </p>
                <p className="mt-2 text-xs text-stone-500">
                  調整上方「分潤預設成數」並儲存後，會在背景依目前大總表重算分潤表；若金額仍不對，請至「分潤表」按「重算分潤金額」。
                </p>
              </div>

              {/* 3. 專案類型 */}
              <div className="rounded-xl border border-stone-200/90 bg-stone-50/90 p-4">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="font-semibold text-amber-800">專案類型</h3>
                  <button
                    type="button"
                    disabled={savingConfig === "project_types"}
                    onClick={async () => {
                      setSavingConfig("project_types");
                      try {
                        const res = await fetch("/api/system-config", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: "project_types", value: projectTypesOptions }) });
                        const data = (await safeResJson(res)) as { ok?: boolean; config?: { project_types: string[] } };
                        if (res.ok && data.ok && data.config) {
                          setSystemConfig((c) => c ? { ...c, project_types: data.config!.project_types } : null);
                          await refreshDashboardData(["systemConfig", "master"]);
                        }
                      } catch {}
                      setSavingConfig(null);
                    }}
                    className="rounded-lg bg-amber-100/90 px-3 py-1.5 text-xs font-bold text-amber-800 transition hover:bg-amber-200/60 disabled:opacity-60"
                  >
                    {savingConfig === "project_types" ? "儲存中" : "儲存"}
                  </button>
                </div>
                <div className="flex flex-wrap gap-2">
                  {projectTypesOptions.map((t, i) => (
                    <span key={t} className="inline-flex items-center gap-1 rounded-full bg-stone-100 px-2.5 py-1 text-xs text-stone-600">
                      {t}
                      <button type="button" onClick={() => setSystemConfig((c) => ({ ...(c ?? { master_payout_defaults: { ...MASTER_PAYOUT_DEFAULTS }, project_types: [...PROJECT_TYPES], role_visibility: {} }), project_types: projectTypesOptions.filter((_, j) => j !== i) }))} className="text-stone-500 hover:text-amber-800">×</button>
                    </span>
                  ))}
                  <input
                    type="text"
                    placeholder="+ 新增類型"
                    className="w-24 rounded border border-dashed border-stone-300 bg-transparent px-2 py-1 text-xs text-stone-500 placeholder:text-stone-400 focus:border-amber-400/70 focus:outline-none"
                    onKeyDown={(e) => {
                      if (e.key !== "Enter") return;
                      const v = (e.target as HTMLInputElement).value.trim();
                      if (v && !projectTypesOptions.includes(v)) { setSystemConfig((c) => ({ ...(c ?? { master_payout_defaults: { ...MASTER_PAYOUT_DEFAULTS }, project_types: [...PROJECT_TYPES], role_visibility: {} }), project_types: [...projectTypesOptions, v] })); (e.target as HTMLInputElement).value = ""; }
                    }}
                  />
                </div>
              </div>

              {/* 專案狀態選項（大總表「專案狀態」下拉） */}
              <div className="rounded-xl border border-stone-200/90 bg-stone-50/90 p-4">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="font-semibold text-amber-800">專案狀態選項</h3>
                  <button
                    type="button"
                    disabled={savingConfig === "project_status_options"}
                    onClick={async () => {
                      setSavingConfig("project_status_options");
                      try {
                        const res = await fetch("/api/system-config", {
                          method: "PUT",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ key: "project_status_options", value: projectStatusOptions }),
                        });
                        const data = (await safeResJson(res)) as { ok?: boolean; config?: { project_status_options?: string[] } };
                        if (res.ok && data.ok && data.config) {
                          setSystemConfig((c) => (c ? { ...c, project_status_options: data.config!.project_status_options } : null));
                          await refreshDashboardData(["systemConfig", "master"]);
                        }
                      } catch {
                        /* ignore */
                      }
                      setSavingConfig(null);
                    }}
                    className="rounded-lg bg-amber-100/90 px-3 py-1.5 text-xs font-bold text-amber-800 transition hover:bg-amber-200/60 disabled:opacity-60"
                  >
                    {savingConfig === "project_status_options" ? "儲存中" : "儲存"}
                  </button>
                </div>
                <p className="mb-3 text-xs text-stone-500">
                  新增／編輯大總表時「專案狀態」的下拉選項。存於 <code className="rounded bg-stone-200/80 px-1 py-0.5 text-[10px]">system_config.project_status_options</code>
                </p>
                <div className="flex flex-wrap gap-2">
                  {projectStatusOptions.map((s, i) => (
                    <span key={`${s}-${i}`} className="inline-flex items-center gap-1 rounded-full bg-stone-100 px-2.5 py-1 text-xs text-stone-600">
                      {s}
                      <button
                        type="button"
                        onClick={() =>
                          setSystemConfig((c) => ({
                            ...(c ?? {
                              master_payout_defaults: { ...MASTER_PAYOUT_DEFAULTS },
                              project_types: [...PROJECT_TYPES],
                              role_visibility: {},
                            }),
                            project_status_options: projectStatusOptions.filter((_, j) => j !== i),
                          }))
                        }
                        className="text-stone-500 hover:text-amber-800"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                  <input
                    type="text"
                    placeholder="+ 新增狀態"
                    className="w-28 rounded border border-dashed border-stone-300 bg-transparent px-2 py-1 text-xs text-stone-500 placeholder:text-stone-400 focus:border-amber-400/70 focus:outline-none"
                    onKeyDown={(e) => {
                      if (e.key !== "Enter") return;
                      const v = (e.target as HTMLInputElement).value.trim();
                      if (v && !projectStatusOptions.includes(v)) {
                        setSystemConfig((c) => ({
                          ...(c ?? {
                            master_payout_defaults: { ...MASTER_PAYOUT_DEFAULTS },
                            project_types: [...PROJECT_TYPES],
                            role_visibility: {},
                          }),
                          project_status_options: [...projectStatusOptions, v],
                        }));
                        (e.target as HTMLInputElement).value = "";
                      }
                    }}
                  />
                </div>
              </div>

              {/* 專案費用類型選項（大總表「專案費用類型」下拉） */}
              <div className="rounded-xl border border-stone-200/90 bg-stone-50/90 p-4">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="font-semibold text-amber-800">專案費用類型選項</h3>
                  <button
                    type="button"
                    disabled={savingConfig === "project_expense_type_options"}
                    onClick={async () => {
                      setSavingConfig("project_expense_type_options");
                      try {
                        const res = await fetch("/api/system-config", {
                          method: "PUT",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ key: "project_expense_type_options", value: projectExpenseTypeOptions }),
                        });
                        const data = (await safeResJson(res)) as {
                          ok?: boolean;
                          config?: { project_expense_type_options?: string[] };
                        };
                        if (res.ok && data.ok && data.config) {
                          setSystemConfig((c) =>
                            c ? { ...c, project_expense_type_options: data.config!.project_expense_type_options } : null
                          );
                          await refreshDashboardData(["systemConfig", "master"]);
                        }
                      } catch {
                        /* ignore */
                      }
                      setSavingConfig(null);
                    }}
                    className="rounded-lg bg-amber-100/90 px-3 py-1.5 text-xs font-bold text-amber-800 transition hover:bg-amber-200/60 disabled:opacity-60"
                  >
                    {savingConfig === "project_expense_type_options" ? "儲存中" : "儲存"}
                  </button>
                </div>
                <p className="mb-3 text-xs text-stone-500">
                  新增／編輯大總表時「專案費用類型」的下拉選項。存於{" "}
                  <code className="rounded bg-stone-200/80 px-1 py-0.5 text-[10px]">system_config.project_expense_type_options</code>
                </p>
                <div className="flex flex-wrap gap-2">
                  {projectExpenseTypeOptions.map((s, i) => (
                    <span key={`${s}-${i}`} className="inline-flex items-center gap-1 rounded-full bg-stone-100 px-2.5 py-1 text-xs text-stone-600">
                      {s}
                      <button
                        type="button"
                        onClick={() =>
                          setSystemConfig((c) => ({
                            ...(c ?? {
                              master_payout_defaults: { ...MASTER_PAYOUT_DEFAULTS },
                              project_types: [...PROJECT_TYPES],
                              role_visibility: {},
                            }),
                            project_expense_type_options: projectExpenseTypeOptions.filter((_, j) => j !== i),
                          }))
                        }
                        className="text-stone-500 hover:text-amber-800"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                  <input
                    type="text"
                    placeholder="+ 新增類型"
                    className="w-28 rounded border border-dashed border-stone-300 bg-transparent px-2 py-1 text-xs text-stone-500 placeholder:text-stone-400 focus:border-amber-400/70 focus:outline-none"
                    onKeyDown={(e) => {
                      if (e.key !== "Enter") return;
                      const v = (e.target as HTMLInputElement).value.trim();
                      if (v && !projectExpenseTypeOptions.includes(v)) {
                        setSystemConfig((c) => ({
                          ...(c ?? {
                            master_payout_defaults: { ...MASTER_PAYOUT_DEFAULTS },
                            project_types: [...PROJECT_TYPES],
                            role_visibility: {},
                          }),
                          project_expense_type_options: [...projectExpenseTypeOptions, v],
                        }));
                        (e.target as HTMLInputElement).value = "";
                      }
                    }}
                  />
                </div>
              </div>

              {/* 任務類型選項（任務表「任務類型」下拉） */}
              <div className="rounded-xl border border-stone-200/90 bg-stone-50/90 p-4">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="font-semibold text-amber-800">任務類型選項</h3>
                  <button
                    type="button"
                    disabled={savingConfig === "task_type_options"}
                    onClick={async () => {
                      setSavingConfig("task_type_options");
                      try {
                        const res = await fetch("/api/system-config", {
                          method: "PUT",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ key: "task_type_options", value: taskTypeOptions }),
                        });
                        const data = (await safeResJson(res)) as { ok?: boolean; config?: { task_type_options?: string[] } };
                        if (res.ok && data.ok && data.config) {
                          setSystemConfig((c) => (c ? { ...c, task_type_options: data.config!.task_type_options } : null));
                          await refreshDashboardData(["systemConfig"]);
                        }
                      } catch {
                        /* ignore */
                      }
                      setSavingConfig(null);
                    }}
                    className="rounded-lg bg-amber-100/90 px-3 py-1.5 text-xs font-bold text-amber-800 transition hover:bg-amber-200/60 disabled:opacity-60"
                  >
                    {savingConfig === "task_type_options" ? "儲存中" : "儲存"}
                  </button>
                </div>
                <p className="mb-3 text-xs text-stone-500">任務列表「任務類型」欄的下拉選項；可自訂分類名稱。</p>
                <div className="flex flex-wrap gap-2">
                  {taskTypeOptions.map((s, i) => (
                    <span key={`${s}-${i}`} className="inline-flex items-center gap-1 rounded-full bg-stone-100 px-2.5 py-1 text-xs text-stone-600">
                      {s}
                      <button
                        type="button"
                        onClick={() =>
                          setSystemConfig((c) => ({
                            ...(c ?? {
                              master_payout_defaults: { ...MASTER_PAYOUT_DEFAULTS },
                              project_types: [...PROJECT_TYPES],
                              role_visibility: {},
                            }),
                            task_type_options: taskTypeOptions.filter((_, j) => j !== i),
                          }))
                        }
                        className="text-stone-500 hover:text-amber-800"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                  <input
                    type="text"
                    placeholder="+ 新增類型"
                    className="w-28 rounded border border-dashed border-stone-300 bg-transparent px-2 py-1 text-xs text-stone-500 placeholder:text-stone-400 focus:border-amber-400/70 focus:outline-none"
                    onKeyDown={(e) => {
                      if (e.key !== "Enter") return;
                      const v = (e.target as HTMLInputElement).value.trim();
                      if (v && !taskTypeOptions.includes(v)) {
                        setSystemConfig((c) => ({
                          ...(c ?? {
                            master_payout_defaults: { ...MASTER_PAYOUT_DEFAULTS },
                            project_types: [...PROJECT_TYPES],
                            role_visibility: {},
                          }),
                          task_type_options: [...taskTypeOptions, v],
                        }));
                        (e.target as HTMLInputElement).value = "";
                      }
                    }}
                  />
                </div>
              </div>

              {/* 4. 專案權限設定 */}
              <div className="rounded-xl border border-stone-200/90 bg-stone-50/90 p-4">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="font-semibold text-amber-800">專案權限設定</h3>
                  <button
                    type="button"
                    disabled={savingConfig === "role_permissions"}
                    onClick={async () => {
                      setSavingConfig("role_permissions");
                      try {
                        const res = await fetch("/api/system-config", {
                          method: "PUT",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ key: "role_permissions", value: rolePermissions }),
                        });
                        const data = (await safeResJson(res)) as {
                          ok?: boolean;
                          config?: { role_permissions?: { master?: { create?: string[]; update?: string[]; delete?: string[] } } };
                        };
                        if (res.ok && data.ok && data.config) {
                          setSystemConfig((c) => (c ? { ...c, role_permissions: data.config!.role_permissions } : c));
                          await refreshDashboardData(["systemConfig"]);
                        }
                      } catch {
                        /* ignore */
                      }
                      setSavingConfig(null);
                    }}
                    className="rounded-lg bg-amber-100/90 px-3 py-1.5 text-xs font-bold text-amber-800 transition hover:bg-amber-200/60 disabled:opacity-60"
                  >
                    {savingConfig === "role_permissions" ? "儲存中" : "儲存"}
                  </button>
                </div>
                <p className="mb-2 text-xs text-stone-500">
                  勾選各角色可執行的操作。未勾選即沒有該操作權限。金額／成本已全面開放修改，異動會寫入「修改紀錄」；「編輯分潤成數」僅控分潤成數欄位。
                </p>
                <div className="space-y-2">
                  {[
                    { key: "create" as const, label: "新增專案" },
                    { key: "update" as const, label: "編輯分潤成數" },
                    { key: "delete" as const, label: "刪除專案" },
                  ].map(({ key, label }) => (
                    <div key={key} className="flex items-center gap-3">
                      <span className="w-20 text-xs font-medium text-stone-500">{label}</span>
                      <div className="flex flex-wrap gap-2">
                        {displayRoles.map((role) => {
                          const checked = rolePermissions.master[key].includes(role);
                          return (
                            <label key={role} className="inline-flex items-center gap-1 rounded-full bg-stone-50 px-2.5 py-1 text-xs text-stone-700">
                              <input
                                type="checkbox"
                                className="h-3.5 w-3.5 rounded border-stone-300 bg-white text-amber-600"
                                checked={checked}
                                onChange={(e) => {
                                  const nextList = checked
                                    ? rolePermissions.master[key].filter((r) => r !== role)
                                    : [...rolePermissions.master[key], role];
                                  setSystemConfig((c) => {
                                    const base = c ?? {
                                      master_payout_defaults: { ...MASTER_PAYOUT_DEFAULTS },
                                      project_types: [...PROJECT_TYPES],
                                      role_visibility: {},
                                      roles: [...displayRoles],
                                    };
                                    const current = (base as unknown as { role_permissions?: { master?: { create?: string[]; update?: string[]; delete?: string[] } } }).role_permissions ?? rolePermissions;
                                    return {
                                      ...base,
                                      role_permissions: {
                                        master: {
                                          ...current.master,
                                          [key]: nextList,
                                        },
                                      },
                                    };
                                  });
                                }}
                              />
                              <span>{role}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Table 欄位（唯讀參考） */}
              <div className="rounded-xl border border-stone-200/90 bg-stone-50/90 p-4">
                <h3 className="mb-2 font-semibold text-amber-800">Table 欄位參考</h3>
                <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-stone-500">
                  {TABLE_KEYS.map((tk) => (
                    <span key={tk}>{TABLE_LABELS[tk] ?? tk}: {(TABLE_COLUMNS[tk] ?? []).map((c) => c.key).join(", ")}</span>
                  ))}
                </div>
              </div>
            </div>
          </section>
        )}

      {/* 新增使用者 Modal */}
      {showCreateUser && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-stone-900/30 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-2xl border border-stone-200/90 bg-white shadow-2xl ring-1 ring-stone-200/80">
            <header className="flex items-center justify-between border-b border-stone-200/90 bg-stone-100/90 px-6 py-4">
              <h2 className="text-xl font-bold tracking-tight text-stone-900">新增使用者</h2>
              <button
                type="button"
                onClick={() => {
                  setShowCreateUser(false);
                  setCreateUserError(null);
                }}
                className="rounded-xl border border-stone-300 bg-stone-50 px-4 py-2 text-sm font-semibold text-stone-600 transition hover:bg-amber-50 hover:text-amber-800"
              >
                關閉
              </button>
            </header>
            <form
              className="p-6"
              onSubmit={async (e) => {
                e.preventDefault();
                setCreateUserError(null);
                const email = createUserForm.email.trim().toLowerCase();
                if (!email || !createUserForm.name.trim() || !createUserForm.password.trim()) {
                  setCreateUserError("帳號、姓名、密碼為必填");
                  return;
                }
                if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
                  setCreateUserError("帳號必須為有效的 Email 格式（供發信通知使用）");
                  return;
                }
                setCreatingUser(true);
                try {
                  const res = await fetch("/api/users", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ ...createUserForm, email }),
                  });
                  const data = (await safeResJson(res)) as { ok?: boolean; error?: string; user?: User };
                  if (!res.ok || !data.ok) {
                    setCreateUserError(data.error ?? "新增失敗");
                    setCreatingUser(false);
                    return;
                  }
                  setUsers((prev) => [data.user!, ...prev]);
                  setShowCreateUser(false);
                  setCreatingUser(false);
                } catch (err) {
                  setCreateUserError(err instanceof Error ? err.message : "新增失敗");
                  setCreatingUser(false);
                }
              }}
            >
              {createUserError && (
                <p className="mb-4 rounded-lg bg-amber-100/90 px-3 py-2 text-sm font-medium text-amber-800">{createUserError}</p>
              )}
              <div className="space-y-4">
                <InputField label="帳號 (Email)" type="email" value={createUserForm.email} onChange={(v) => setCreateUserForm((f) => ({ ...f, email: v }))} />
                <InputField label="姓名" value={createUserForm.name} onChange={(v) => setCreateUserForm((f) => ({ ...f, name: v }))} />
                <InputField label="密碼" type="password" value={createUserForm.password} onChange={(v) => setCreateUserForm((f) => ({ ...f, password: v }))} />
                <SelectField
                  className="relative z-[25]"
                  label="角色"
                  value={displayRoles.includes(createUserForm.role) ? createUserForm.role : (displayRoles[0] ?? "經紀人")}
                  onChange={(v) => setCreateUserForm((f) => ({ ...f, role: v }))}
                  options={[...displayRoles]}
                />
                <div>
                  <InputField label="部門（選填）" value={createUserForm.dept} onChange={(v) => setCreateUserForm((f) => ({ ...f, dept: v }))} />
                  <p className="mt-1 text-xs leading-relaxed text-stone-500">
                    內部備註用（例如業務組），可留空。這裡不是「職位選單」：職位請改上面「角色」。
                  </p>
                </div>
                {createUserForm.role === "KOL" ? (
                  <div>
                    <SearchableSelectField
                      label="責任範圍：綁定合作夥伴 (PartnerID)"
                      value={kolScopeButtonLabel(createUserForm.scope, kolPartnerScopeOptions)}
                      onChange={(v) =>
                        setCreateUserForm((f) => ({ ...f, scope: v ? parseKolPartnerOptionToScope(v) : "" }))
                      }
                      options={kolPartnerScopeOptions}
                      searchPlaceholder="搜尋編號或 KOL 名稱…"
                      emptyHint="尚無合作夥伴時請先到「合作夥伴」新增 KOL"
                    />
                    <p className="mt-1 text-xs leading-relaxed text-stone-500">
                      選填：選取後會寫入 PartnerID，用來對應專案。若不選，則以登入 Email 與合作夥伴表的 Email 一致時仍可對應。
                    </p>
                  </div>
                ) : (
                  <div>
                    <InputField label="責任範圍 (scope)" value={createUserForm.scope} onChange={(v) => setCreateUserForm((f) => ({ ...f, scope: v }))} />
                    <p className="mt-1 text-xs leading-relaxed text-stone-500">
                      經紀人常見：<span className="font-mono text-stone-600">主管</span>、<span className="font-mono text-stone-600">*</span> 或留空（依公司規範）。
                    </p>
                  </div>
                )}
                {createUserForm.role !== "KOL" ? (
                  <div>
                    <SearchableSelectField
                      label="直屬主管"
                      value={createUserForm.直屬主管}
                      onChange={(v) => setCreateUserForm((f) => ({ ...f, 直屬主管: v }))}
                      options={employeeUserNames.filter((name) => name !== createUserForm.name.trim())}
                      searchPlaceholder="搜尋員工…"
                      emptyHint="沒填的話，這個人新開的專案主管是 Andy"
                    />
                    <p className="mt-1 text-xs leading-relaxed text-stone-500">可以不填。主管自己開的案子，會同時拿專案PM 7.5% 和主管 2.5%，一共 10%。</p>
                  </div>
                ) : null}
              </div>
              <div className="mt-6 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setShowCreateUser(false);
                    setCreateUserError(null);
                  }}
                  className="rounded-xl border border-stone-300 bg-stone-50 px-4 py-2.5 text-sm font-semibold text-stone-600 transition hover:bg-stone-100"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={creatingUser}
                  className="rounded-xl bg-amber-500 px-5 py-2.5 text-sm font-bold text-slate-900 shadow-lg shadow-amber-200/30 transition hover:bg-amber-400 disabled:opacity-60"
                >
                  {creatingUser ? "新增中..." : "新增"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 新增合作夥伴 / KOL Modal */}
      {showCreatePartner && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-stone-900/30 backdrop-blur-sm p-4">
          <div className="w-full max-w-3xl rounded-2xl border border-stone-200/90 bg-white shadow-2xl ring-1 ring-stone-200/80">
            <form
              className="flex max-h-[90vh] flex-col"
              onSubmit={async (e) => {
                e.preventDefault();
                setCreatePartnerError(null);
                if (!createPartnerForm.PartnerID.trim()) {
                  setCreatePartnerError("PartnerID 未取得，請關閉後再開啟新增或重新整理");
                  return;
                }
                if (!createPartnerForm.合作夥伴名稱.trim()) {
                  setCreatePartnerError("合作夥伴名稱 為必填");
                  return;
                }
                const pid = createPartnerForm.PartnerID.trim();
                if (partners.some((p) => String(p.PartnerID ?? "").trim() === pid)) {
                  setCreatePartnerError("此編號已存在。請關閉後重新開啟新增，系統會取下一個編號。");
                  return;
                }
                const dup = findPartnerDuplicateInList(partners, {
                  合作夥伴名稱: createPartnerForm.合作夥伴名稱,
                  Email: createPartnerForm.Email,
                });
                if (dup) {
                  setCreatePartnerError(formatPartnerDuplicateError(dup));
                  return;
                }
                setCreatingPartner(true);
                try {
                  const res = await fetch("/api/partners", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(createPartnerForm),
                  });
                  const data = (await safeResJson(res)) as {
                    ok?: boolean;
                    error?: string;
                    partner?: PartnerRow;
                  };
                  if (!res.ok || !data.ok || !data.partner) {
                    setCreatePartnerError(data.error ?? "新增失敗");
                    setCreatingPartner(false);
                    return;
                  }
                  setPartners((prev) => [data.partner!, ...prev]);
                  setShowCreatePartner(false);
                  setCreatingPartner(false);
                } catch (err) {
                  setCreatePartnerError(err instanceof Error ? err.message : "新增失敗");
                  setCreatingPartner(false);
                }
              }}
            >
              <header className="flex items-center justify-between border-b border-stone-200/90 bg-stone-100/90 px-6 py-4">
                <h2 className="text-xl font-bold tracking-tight text-stone-900">新增合作夥伴 / KOL</h2>
                <button
                  type="button"
                  onClick={() => {
                    setShowCreatePartner(false);
                    setCreatePartnerError(null);
                  }}
                  className="rounded-xl border border-stone-300 bg-stone-50 px-4 py-2 text-sm font-semibold text-stone-600 transition hover:bg-amber-50 hover:text-amber-800"
                >
                  關閉
                </button>
              </header>
              <div className="flex-1 space-y-4 overflow-y-auto px-6 py-4 text-sm text-stone-800">
                {createPartnerError && (
                  <p className="mb-2 rounded-lg bg-amber-100/90 px-3 py-2 text-xs font-medium text-amber-800">{createPartnerError}</p>
                )}
                <div className="grid gap-4 md:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">PartnerID（自動編號 KOL-001 起）*</label>
                    <input
                      type="text"
                      value={createPartnerForm.PartnerID}
                      readOnly
                      className="w-full rounded-lg border border-stone-200/90 bg-stone-100 px-3 py-1.5 text-sm text-stone-600"
                      title="依資料庫現有 KOL-編號遞增，無需手填"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">合作夥伴名稱 *</label>
                    <input
                      type="text"
                      value={createPartnerForm.合作夥伴名稱}
                      onChange={(e) => setCreatePartnerForm((f) => ({ ...f, 合作夥伴名稱: e.target.value }))}
                      className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                    />
                    <p className="mt-1 text-[11px] text-stone-500">
                      系統會比對現有 KOL 列表，相同編號、名稱或 Email 無法重複新增。
                    </p>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">類別一</label>
                    <select
                      value={createPartnerForm.類別一}
                      onChange={(e) => setCreatePartnerForm((f) => ({ ...f, 類別一: e.target.value }))}
                      className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                    >
                      <option value="">— 請選擇 —</option>
                      {createPartnerForm.類別一 &&
                        !partnerFormOptions?.categories.類別一.includes(createPartnerForm.類別一) && (
                          <option value={createPartnerForm.類別一}>{createPartnerForm.類別一}（目前值）</option>
                        )}
                      {(partnerFormOptions?.categories.類別一 ?? []).map((v) => (
                        <option key={`c1-${v}`} value={v}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">類別二</label>
                    <select
                      value={createPartnerForm.類別二}
                      onChange={(e) => setCreatePartnerForm((f) => ({ ...f, 類別二: e.target.value }))}
                      className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                    >
                      <option value="">— 請選擇 —</option>
                      {createPartnerForm.類別二 &&
                        !partnerFormOptions?.categories.類別二.includes(createPartnerForm.類別二) && (
                          <option value={createPartnerForm.類別二}>{createPartnerForm.類別二}（目前值）</option>
                        )}
                      {(partnerFormOptions?.categories.類別二 ?? []).map((v) => (
                        <option key={`c2-${v}`} value={v}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">類別三</label>
                    <select
                      value={createPartnerForm.類別三}
                      onChange={(e) => setCreatePartnerForm((f) => ({ ...f, 類別三: e.target.value }))}
                      className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                    >
                      <option value="">— 請選擇 —</option>
                      {createPartnerForm.類別三 &&
                        !partnerFormOptions?.categories.類別三.includes(createPartnerForm.類別三) && (
                          <option value={createPartnerForm.類別三}>{createPartnerForm.類別三}（目前值）</option>
                        )}
                      {(partnerFormOptions?.categories.類別三 ?? []).map((v) => (
                        <option key={`c3-${v}`} value={v}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">社群網站</label>
                    <textarea
                      value={createPartnerForm.社群網站}
                      onChange={(e) => setCreatePartnerForm((f) => ({ ...f, 社群網站: e.target.value }))}
                      placeholder="一行一個網址（支援 Facebook、Instagram、YouTube、Line、LinkedIn 等）"
                      rows={3}
                      className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900 placeholder:text-stone-500"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">粉絲數</label>
                    <input
                      type="text"
                      value={createPartnerForm.粉絲數}
                      onChange={(e) => setCreatePartnerForm((f) => ({ ...f, 粉絲數: e.target.value }))}
                      className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">頻道｜節目名稱</label>
                    <input
                      type="text"
                      value={createPartnerForm["頻道｜節目名稱"]}
                      onChange={(e) => setCreatePartnerForm((f) => ({ ...f, "頻道｜節目名稱": e.target.value }))}
                      className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">資料夾</label>
                    <input
                      type="text"
                      value={createPartnerForm.資料夾}
                      onChange={(e) => setCreatePartnerForm((f) => ({ ...f, 資料夾: e.target.value }))}
                      className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">
                      KOL開發者{!canEditVisibility && "— 僅董事長／管理者可指定"}
                    </label>
                    {canEditVisibility ? (
                      <input
                        type="text"
                        value={createPartnerForm.KOL開發者}
                        onChange={(e) => setCreatePartnerForm((f) => ({ ...f, KOL開發者: e.target.value }))}
                        placeholder="可輸入內部或外部人員名稱"
                        className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                      />
                    ) : (
                      <p className="rounded-lg border border-stone-200/90 bg-stone-50 px-3 py-1.5 text-sm text-stone-500">
                        僅董事長／管理者可指定
                      </p>
                    )}
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">經銷約開始日</label>
                    <input
                      type="date"
                      value={toHtmlDateValue(createPartnerForm.經銷約開始日)}
                      onChange={(e) => setCreatePartnerForm((f) => ({ ...f, 經銷約開始日: e.target.value }))}
                      className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">經銷約結束日</label>
                    <input
                      type="date"
                      value={toHtmlDateValue(createPartnerForm.經銷約結束日)}
                      onChange={(e) => setCreatePartnerForm((f) => ({ ...f, 經銷約結束日: e.target.value }))}
                      className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">自來件分潤%數</label>
                    <input
                      type="text"
                      placeholder="例：20%"
                      value={createPartnerForm.自來件分潤}
                      onChange={(e) => setCreatePartnerForm((f) => ({ ...f, 自來件分潤: e.target.value }))}
                      className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">SDH開發件分潤%數</label>
                    <input
                      type="text"
                      placeholder="例：20%"
                      value={createPartnerForm["SDH開發分件分潤"]}
                      onChange={(e) => setCreatePartnerForm((f) => ({ ...f, "SDH開發分件分潤": e.target.value }))}
                      className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">Email</label>
                    <input
                      type="email"
                      value={createPartnerForm.Email}
                      onChange={(e) => setCreatePartnerForm((f) => ({ ...f, Email: e.target.value }))}
                      className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">分級</label>
                    <input
                      type="text"
                      value={createPartnerForm.分級}
                      onChange={(e) => setCreatePartnerForm((f) => ({ ...f, 分級: e.target.value }))}
                      className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className="mb-1 block text-xs font-semibold text-stone-500">
                      合作報價
                      <span className="ml-1.5 font-normal text-stone-400">僅內部看，不顯示於客戶名單與老師入口</span>
                    </label>
                    <textarea
                      rows={2}
                      value={createPartnerForm.報價}
                      onChange={(e) => setCreatePartnerForm((f) => ({ ...f, 報價: e.target.value }))}
                      placeholder="文字或數字皆可，例：YT 置入 5 萬／短影音 3 萬"
                      className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                    />
                  </div>
                </div>
                <div className="mt-2 grid gap-3 md:grid-cols-2">
                  <label className="inline-flex items-center gap-2 text-xs text-stone-700">
                    <input
                      type="checkbox"
                      checked={createPartnerForm["是否有經營 私域群"]}
                      onChange={(e) => setCreatePartnerForm((f) => ({ ...f, "是否有經營 私域群": e.target.checked }))}
                      className="h-4 w-4 rounded border-stone-300 bg-stone-50 text-amber-500"
                    />
                    是否有經營 私域群
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs text-stone-700">
                    <input
                      type="checkbox"
                      checked={createPartnerForm.廣告經銷夥伴}
                      onChange={(e) => setCreatePartnerForm((f) => ({ ...f, 廣告經銷夥伴: e.target.checked }))}
                      className="h-4 w-4 rounded border-stone-300 bg-stone-50 text-amber-500"
                    />
                    廣告經銷夥伴
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs text-stone-700">
                    <input
                      type="checkbox"
                      checked={createPartnerForm.節目製作夥伴}
                      onChange={(e) => setCreatePartnerForm((f) => ({ ...f, 節目製作夥伴: e.target.checked }))}
                      className="h-4 w-4 rounded border-stone-300 bg-stone-50 text-amber-500"
                    />
                    節目製作夥伴
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs text-stone-700">
                    <input
                      type="checkbox"
                      checked={createPartnerForm.課程製作夥伴}
                      onChange={(e) => setCreatePartnerForm((f) => ({ ...f, 課程製作夥伴: e.target.checked }))}
                      className="h-4 w-4 rounded border-stone-300 bg-stone-50 text-amber-500"
                    />
                    課程製作夥伴
                  </label>
                </div>
              </div>
              <footer className="flex justify-end gap-3 border-t border-stone-200/90 bg-stone-100/90 px-6 py-4">
                <button
                  type="button"
                  onClick={() => {
                    setShowCreatePartner(false);
                    setCreatePartnerError(null);
                  }}
                  className="rounded-xl border border-stone-300 bg-stone-50 px-4 py-2.5 text-sm font-semibold text-stone-600 transition hover:bg-stone-100"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={creatingPartner}
                  className="rounded-xl bg-amber-500 px-5 py-2.5 text-sm font-bold text-slate-900 shadow-lg shadow-amber-200/30 transition hover:bg-amber-400 disabled:opacity-60"
                >
                  {creatingPartner ? "新增中..." : "新增 KOL"}
                </button>
              </footer>
            </form>
          </div>
        </div>
      )}

      {/* 編輯 / 檢視合作夥伴 Modal */}
      {showEditPartner && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-stone-900/30 backdrop-blur-sm p-4">
          <div className="w-full max-w-3xl rounded-2xl border border-stone-200/90 bg-white shadow-2xl ring-1 ring-stone-200/80">
            <div className="flex max-h-[90vh] flex-col">
              <header className="flex items-center justify-between border-b border-stone-200/90 bg-stone-100/90 px-6 py-4">
                <h2 className="text-xl font-bold tracking-tight text-stone-900">
                  {canEditVisibility || canPartnerAgentSave ? "編輯合作夥伴 / KOL" : "合作夥伴詳情"}
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    setShowEditPartner(false);
                    setPartnerEditError(null);
                    setEditingPartnerSource(null);
                  }}
                  className="rounded-xl border border-stone-300 bg-stone-50 px-4 py-2 text-sm font-semibold text-stone-600 transition hover:bg-amber-50 hover:text-amber-800"
                >
                  關閉
                </button>
              </header>
              <div className="flex-1 space-y-4 overflow-y-auto px-6 py-4 text-sm text-stone-800">
                {partnerEditError && (
                  <p className="mb-2 rounded-lg bg-amber-100/90 px-3 py-2 text-xs font-medium text-amber-800">{partnerEditError}</p>
                )}
                <div className="grid gap-4 md:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">PartnerID</label>
                    <input
                      type="text"
                      value={editPartnerForm.PartnerID}
                      readOnly
                      className="w-full rounded-lg border border-stone-200/90 bg-stone-100 px-3 py-1.5 text-sm text-stone-500"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">
                      合作夥伴名稱 {(canEditVisibility || partnerFieldEditable("合作夥伴名稱")) && "*"}
                    </label>
                    {partnerFieldEditable("合作夥伴名稱") ? (
                      <input
                        type="text"
                        value={editPartnerForm.合作夥伴名稱}
                        onChange={(e) => setEditPartnerForm((f) => ({ ...f, 合作夥伴名稱: e.target.value }))}
                        className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                      />
                    ) : (
                      <p className="rounded-lg border border-stone-200/90 bg-stone-50 px-3 py-1.5 text-sm text-stone-700">{editPartnerForm.合作夥伴名稱 || "—"}</p>
                    )}
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">類別一</label>
                    {partnerFieldEditable("類別一") ? (
                      <select
                        value={editPartnerForm.類別一}
                        onChange={(e) => setEditPartnerForm((f) => ({ ...f, 類別一: e.target.value }))}
                        className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                      >
                        <option value="">— 請選擇 —</option>
                        {editPartnerForm.類別一 &&
                          !partnerFormOptions?.categories.類別一.includes(editPartnerForm.類別一) && (
                            <option value={editPartnerForm.類別一}>{editPartnerForm.類別一}（目前值）</option>
                          )}
                        {(partnerFormOptions?.categories.類別一 ?? []).map((v) => (
                          <option key={`e1-${v}`} value={v}>
                            {v}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <p className="rounded-lg border border-stone-200/90 bg-stone-50 px-3 py-1.5 text-sm text-stone-700">{editPartnerForm.類別一 || "—"}</p>
                    )}
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">類別二</label>
                    {partnerFieldEditable("類別二") ? (
                      <select
                        value={editPartnerForm.類別二}
                        onChange={(e) => setEditPartnerForm((f) => ({ ...f, 類別二: e.target.value }))}
                        className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                      >
                        <option value="">— 請選擇 —</option>
                        {editPartnerForm.類別二 &&
                          !partnerFormOptions?.categories.類別二.includes(editPartnerForm.類別二) && (
                            <option value={editPartnerForm.類別二}>{editPartnerForm.類別二}（目前值）</option>
                          )}
                        {(partnerFormOptions?.categories.類別二 ?? []).map((v) => (
                          <option key={`e2-${v}`} value={v}>
                            {v}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <p className="rounded-lg border border-stone-200/90 bg-stone-50 px-3 py-1.5 text-sm text-stone-700">{editPartnerForm.類別二 || "—"}</p>
                    )}
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">類別三</label>
                    {partnerFieldEditable("類別三") ? (
                      <select
                        value={editPartnerForm.類別三}
                        onChange={(e) => setEditPartnerForm((f) => ({ ...f, 類別三: e.target.value }))}
                        className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                      >
                        <option value="">— 請選擇 —</option>
                        {editPartnerForm.類別三 &&
                          !partnerFormOptions?.categories.類別三.includes(editPartnerForm.類別三) && (
                            <option value={editPartnerForm.類別三}>{editPartnerForm.類別三}（目前值）</option>
                          )}
                        {(partnerFormOptions?.categories.類別三 ?? []).map((v) => (
                          <option key={`e3-${v}`} value={v}>
                            {v}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <p className="rounded-lg border border-stone-200/90 bg-stone-50 px-3 py-1.5 text-sm text-stone-700">{editPartnerForm.類別三 || "—"}</p>
                    )}
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">社群網站</label>
                    {partnerFieldEditable("社群網站") ? (
                      <textarea
                        value={editPartnerForm.社群網站}
                        onChange={(e) => setEditPartnerForm((f) => ({ ...f, 社群網站: e.target.value }))}
                        placeholder="一行一個網址"
                        rows={3}
                        className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900 placeholder:text-stone-500"
                      />
                    ) : (
                      <p className="rounded-lg border border-stone-200/90 bg-stone-50 px-3 py-1.5 text-sm text-stone-700">
                        <SocialLinkIcons value={editPartnerForm.社群網站} />
                      </p>
                    )}
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">粉絲數</label>
                    {partnerFieldEditable("粉絲數") ? (
                      <input
                        type="text"
                        value={editPartnerForm.粉絲數}
                        onChange={(e) => setEditPartnerForm((f) => ({ ...f, 粉絲數: e.target.value }))}
                        className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                      />
                    ) : (
                      <p className="rounded-lg border border-stone-200/90 bg-stone-50 px-3 py-1.5 text-sm text-stone-700">{editPartnerForm.粉絲數 || "—"}</p>
                    )}
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">頻道｜節目名稱</label>
                    {partnerFieldEditable("頻道｜節目名稱") ? (
                      <input
                        type="text"
                        value={editPartnerForm["頻道｜節目名稱"]}
                        onChange={(e) => setEditPartnerForm((f) => ({ ...f, "頻道｜節目名稱": e.target.value }))}
                        className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                      />
                    ) : (
                      <p className="rounded-lg border border-stone-200/90 bg-stone-50 px-3 py-1.5 text-sm text-stone-700">{editPartnerForm["頻道｜節目名稱"] || "—"}</p>
                    )}
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">資料夾</label>
                    {partnerFieldEditable("資料夾") ? (
                      <input
                        type="text"
                        value={editPartnerForm.資料夾}
                        onChange={(e) => setEditPartnerForm((f) => ({ ...f, 資料夾: e.target.value }))}
                        className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                      />
                    ) : (
                      <p className="rounded-lg border border-stone-200/90 bg-stone-50 px-3 py-1.5 text-sm text-stone-700">{editPartnerForm.資料夾 || "—"}</p>
                    )}
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">
                      KOL開發者{!canEditVisibility && "— 僅董事長可改"}
                    </label>
                    {partnerFieldEditable("KOL開發者") ? (
                      <input
                        type="text"
                        value={editPartnerForm.KOL開發者}
                        onChange={(e) => setEditPartnerForm((f) => ({ ...f, KOL開發者: e.target.value }))}
                        placeholder="可輸入內部或外部人員名稱"
                        className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                      />
                    ) : (
                      <p className="rounded-lg border border-stone-200/90 bg-stone-50 px-3 py-1.5 text-sm text-stone-700">{editPartnerForm.KOL開發者 || "—"}</p>
                    )}
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">經銷約開始日</label>
                    {partnerFieldEditable("經銷約開始日") ? (
                      <>
                        <input
                          type="date"
                          value={toHtmlDateValue(editPartnerForm.經銷約開始日)}
                          onChange={(e) => setEditPartnerForm((f) => ({ ...f, 經銷約開始日: e.target.value }))}
                          className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                        />
                        {editPartnerForm.經銷約開始日.trim() !== "" && !toHtmlDateValue(editPartnerForm.經銷約開始日) && (
                          <p className="mt-1 text-[10px] text-amber-800">原紀錄（非標準日期）：{editPartnerForm.經銷約開始日}</p>
                        )}
                      </>
                    ) : (
                      <p className="rounded-lg border border-stone-200/90 bg-stone-50 px-3 py-1.5 text-sm text-stone-700">
                        {formatPartnerDateDisplay(editPartnerForm.經銷約開始日)}
                      </p>
                    )}
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">經銷約結束日</label>
                    {partnerFieldEditable("經銷約結束日") ? (
                      <>
                        <input
                          type="date"
                          value={toHtmlDateValue(editPartnerForm.經銷約結束日)}
                          onChange={(e) => setEditPartnerForm((f) => ({ ...f, 經銷約結束日: e.target.value }))}
                          className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                        />
                        {editPartnerForm.經銷約結束日.trim() !== "" && !toHtmlDateValue(editPartnerForm.經銷約結束日) && (
                          <p className="mt-1 text-[10px] text-amber-800">原紀錄（非標準日期）：{editPartnerForm.經銷約結束日}</p>
                        )}
                      </>
                    ) : (
                      <p className="rounded-lg border border-stone-200/90 bg-stone-50 px-3 py-1.5 text-sm text-stone-700">
                        {formatPartnerDateDisplay(editPartnerForm.經銷約結束日)}
                      </p>
                    )}
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">自來件分潤%數</label>
                    {partnerFieldEditable("自來件分潤") ? (
                      <input
                        type="text"
                        placeholder="例：20%"
                        value={editPartnerForm.自來件分潤}
                        onChange={(e) => setEditPartnerForm((f) => ({ ...f, 自來件分潤: e.target.value }))}
                        className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                      />
                    ) : (
                      <p className="rounded-lg border border-stone-200/90 bg-stone-50 px-3 py-1.5 text-sm text-stone-700">{editPartnerForm.自來件分潤 || "—"}</p>
                    )}
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">SDH開發件分潤%數</label>
                    {partnerFieldEditable("SDH開發分件分潤") ? (
                      <input
                        type="text"
                        placeholder="例：20%"
                        value={editPartnerForm["SDH開發分件分潤"]}
                        onChange={(e) => setEditPartnerForm((f) => ({ ...f, "SDH開發分件分潤": e.target.value }))}
                        className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                      />
                    ) : (
                      <p className="rounded-lg border border-stone-200/90 bg-stone-50 px-3 py-1.5 text-sm text-stone-700">{editPartnerForm["SDH開發分件分潤"] || "—"}</p>
                    )}
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">Email</label>
                    {partnerFieldEditable("Email") ? (
                      <input
                        type="email"
                        value={editPartnerForm.Email}
                        onChange={(e) => setEditPartnerForm((f) => ({ ...f, Email: e.target.value }))}
                        className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                      />
                    ) : (
                      <p className="rounded-lg border border-stone-200/90 bg-stone-50 px-3 py-1.5 text-sm text-stone-700">{editPartnerForm.Email || "—"}</p>
                    )}
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-500">分級</label>
                    {partnerFieldEditable("分級") ? (
                      <input
                        type="text"
                        value={editPartnerForm.分級}
                        onChange={(e) => setEditPartnerForm((f) => ({ ...f, 分級: e.target.value }))}
                        className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                      />
                    ) : (
                      <p className="rounded-lg border border-stone-200/90 bg-stone-50 px-3 py-1.5 text-sm text-stone-700">{editPartnerForm.分級 || "—"}</p>
                    )}
                  </div>
                  <div className="md:col-span-2">
                    <label className="mb-1 block text-xs font-semibold text-stone-500">
                      合作報價
                      <span className="ml-1.5 font-normal text-stone-400">僅內部看，不顯示於客戶名單與老師入口</span>
                    </label>
                    {partnerFieldEditable("報價") ? (
                      <textarea
                        rows={2}
                        value={editPartnerForm.報價}
                        onChange={(e) => setEditPartnerForm((f) => ({ ...f, 報價: e.target.value }))}
                        placeholder="文字或數字皆可，例：YT 置入 5 萬／短影音 3 萬"
                        className="w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm text-stone-900"
                      />
                    ) : (
                      <p className="whitespace-pre-wrap rounded-lg border border-stone-200/90 bg-stone-50 px-3 py-1.5 text-sm text-stone-700">
                        {editPartnerForm.報價 || "—"}
                      </p>
                    )}
                  </div>
                </div>
                <div className="mt-2 grid gap-3 md:grid-cols-2">
                  <label className="inline-flex items-center gap-2 text-xs text-stone-700">
                    {partnerFieldEditable("是否有經營 私域群") ? (
                      <input
                        type="checkbox"
                        checked={editPartnerForm["是否有經營 私域群"]}
                        onChange={(e) => setEditPartnerForm((f) => ({ ...f, "是否有經營 私域群": e.target.checked }))}
                        className="h-4 w-4 rounded border-stone-300 bg-stone-50 text-amber-500"
                      />
                    ) : (
                      <span className="text-amber-800">{editPartnerForm["是否有經營 私域群"] ? "✓" : "—"}</span>
                    )}
                    是否有經營 私域群
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs text-stone-700">
                    {partnerFieldEditable("廣告經銷夥伴") ? (
                      <input
                        type="checkbox"
                        checked={editPartnerForm.廣告經銷夥伴}
                        onChange={(e) => setEditPartnerForm((f) => ({ ...f, 廣告經銷夥伴: e.target.checked }))}
                        className="h-4 w-4 rounded border-stone-300 bg-stone-50 text-amber-500"
                      />
                    ) : (
                      <span className="text-amber-800">{editPartnerForm.廣告經銷夥伴 ? "✓" : "—"}</span>
                    )}
                    廣告經銷夥伴
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs text-stone-700">
                    {partnerFieldEditable("節目製作夥伴") ? (
                      <input
                        type="checkbox"
                        checked={editPartnerForm.節目製作夥伴}
                        onChange={(e) => setEditPartnerForm((f) => ({ ...f, 節目製作夥伴: e.target.checked }))}
                        className="h-4 w-4 rounded border-stone-300 bg-stone-50 text-amber-500"
                      />
                    ) : (
                      <span className="text-amber-800">{editPartnerForm.節目製作夥伴 ? "✓" : "—"}</span>
                    )}
                    節目製作夥伴
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs text-stone-700">
                    {partnerFieldEditable("課程製作夥伴") ? (
                      <input
                        type="checkbox"
                        checked={editPartnerForm.課程製作夥伴}
                        onChange={(e) => setEditPartnerForm((f) => ({ ...f, 課程製作夥伴: e.target.checked }))}
                        className="h-4 w-4 rounded border-stone-300 bg-stone-50 text-amber-500"
                      />
                    ) : (
                      <span className="text-amber-800">{editPartnerForm.課程製作夥伴 ? "✓" : "—"}</span>
                    )}
                    課程製作夥伴
                  </label>
                </div>
              </div>
              {(canEditVisibility || canPartnerAgentSave) && (
                <footer className="flex flex-col gap-2 border-t border-stone-200/90 bg-stone-100/90 px-6 py-4">
                  <div className="flex justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setShowEditPartner(false);
                      setPartnerEditError(null);
                      setEditingPartnerSource(null);
                    }}
                    className="rounded-xl border border-stone-300 bg-stone-50 px-4 py-2.5 text-sm font-semibold text-stone-600 transition hover:bg-stone-100"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={savingPartner}
                    onClick={async () => {
                      setPartnerEditError(null);
                      if (!editPartnerForm.合作夥伴名稱.trim()) {
                        setPartnerEditError("合作夥伴名稱為必填");
                        return;
                      }
                      setSavingPartner(true);
                      try {
                        const fullBody = {
                            PartnerID: editPartnerForm.PartnerID,
                            類別一: editPartnerForm.類別一 || undefined,
                            類別二: editPartnerForm.類別二 || undefined,
                            類別三: editPartnerForm.類別三 || undefined,
                            合作夥伴名稱: editPartnerForm.合作夥伴名稱,
                            社群網站: editPartnerForm.社群網站 || undefined,
                            粉絲數: editPartnerForm.粉絲數 || undefined,
                            "頻道｜節目名稱": editPartnerForm["頻道｜節目名稱"] || undefined,
                            "是否有經營 私域群": editPartnerForm["是否有經營 私域群"],
                            資料夾: editPartnerForm.資料夾 || undefined,
                            KOL開發者: editPartnerForm.KOL開發者 || undefined,
                            經銷約開始日: editPartnerForm.經銷約開始日 || undefined,
                            自來件分潤: editPartnerForm.自來件分潤 || undefined,
                            "SDH開發分件分潤": editPartnerForm["SDH開發分件分潤"] || undefined,
                            經銷約結束日: editPartnerForm.經銷約結束日 || undefined,
                            廣告經銷夥伴: editPartnerForm.廣告經銷夥伴,
                            節目製作夥伴: editPartnerForm.節目製作夥伴,
                            課程製作夥伴: editPartnerForm.課程製作夥伴,
                            Email: editPartnerForm.Email || undefined,
                            分級: editPartnerForm.分級 || undefined,
                            報價: editPartnerForm.報價 || undefined,
                        };
                        // 非管理者不可改 KOL開發者：不送該欄位，API 亦會過濾
                        const patchBody = { ...fullBody } as Record<string, unknown>;
                        if (!canEditVisibility) delete patchBody.KOL開發者;
                        const res = await fetch("/api/partners", {
                          method: "PATCH",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify(patchBody),
                        });
                        const data = (await safeResJson(res)) as {
                          ok?: boolean;
                          error?: string;
                          partner?: PartnerRow;
                        };
                        if (!res.ok || !data.ok || !data.partner) {
                          setPartnerEditError(data.error ?? "更新失敗");
                          setSavingPartner(false);
                          return;
                        }
                        const updated = data.partner!;
                        setPartners((prev) =>
                          prev.map((p) => (p.PartnerID === updated.PartnerID ? updated : p))
                        );
                        if (updated.PartnerID) fetchPartnerEditLogs(updated.PartnerID);
                        setShowEditPartner(false);
                        setEditingPartnerSource(null);
                        setSavingPartner(false);
                      } catch (err) {
                        setPartnerEditError(err instanceof Error ? err.message : "更新失敗");
                        setSavingPartner(false);
                      }
                    }}
                    className="rounded-xl bg-amber-500 px-5 py-2.5 text-sm font-bold text-slate-900 shadow-lg shadow-amber-200/30 transition hover:bg-amber-400 disabled:opacity-60"
                  >
                    {savingPartner ? "儲存中..." : "儲存"}
                  </button>
                  </div>
                </footer>
              )}
            </div>
          </div>
        </div>
      )}

        {/* 合作夥伴 / KOL */}
        {activeSection === "partners" && (
        <section className="rounded-2xl border border-stone-200/90 bg-white/90 p-4 shadow-xl ring-1 ring-amber-100/60 sm:p-6">
          {partnersLoadError && (
            <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-200">
              <p className="font-semibold text-amber-700">合作夥伴列表載入異常（已嘗試備援查詢）</p>
              <p className="mt-1 text-xs text-amber-200/90">{partnersLoadError}</p>
              <p className="mt-2 text-xs text-stone-500">若仍無資料，請在 Supabase 確認 public.partners 欄位名是否與程式一致，或表內是否有列。</p>
            </div>
          )}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="text-xl font-bold tracking-tight text-stone-900">合作夥伴 / KOL</h2>
              <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-xs font-semibold text-stone-600">
                {partnersApprovedCount} 位
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <input
                type="text"
                value={partnersSearch}
                onChange={(e) => setPartnersSearch(e.target.value)}
                placeholder="搜尋 PartnerID、合作夥伴名稱、Email…"
                className="w-60 rounded-full border border-stone-200 bg-stone-50 px-3.5 py-1.5 text-xs text-stone-800 placeholder:text-stone-500 focus:border-amber-500/60 focus:outline-none"
              />
              <>
                  <Link
                    href="/kol-catalog"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-amber-500 to-amber-400 px-5 py-2 text-sm font-bold text-slate-900 shadow-md shadow-amber-300/50 ring-2 ring-amber-400/40 transition hover:from-amber-400 hover:to-amber-300 hover:shadow-lg"
                  >
                    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden className="shrink-0">
                      <path
                        d="M3 8.5h7.5M8.5 5L12 8.5 8.5 12"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.75"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                    KOL 合作名單（客戶版）
                  </Link>
                  <button
                    type="button"
                    onClick={async () => {
                      await refreshDashboardData(["users"]);
                      const opts = await fetchPartnerFormOptions();
                      setCreatePartnerForm({
                        PartnerID: opts?.nextPartnerId ?? "",
                        類別一: "",
                        類別二: "",
                        類別三: "",
                        合作夥伴名稱: "",
                        社群網站: "",
                        粉絲數: "",
                        "頻道｜節目名稱": "",
                        "是否有經營 私域群": false,
                        資料夾: "",
                        KOL開發者: "",
                        經銷約開始日: "",
                        自來件分潤: "",
                        "SDH開發分件分潤": "",
                        經銷約結束日: "",
                        廣告經銷夥伴: false,
                        節目製作夥伴: false,
                        課程製作夥伴: false,
                        Email: "",
                        分級: "",
                        報價: "",
                      });
                      setCreatePartnerError(null);
                      setShowCreatePartner(true);
                    }}
                    className="rounded-full bg-amber-500 px-4 py-1.5 text-xs font-bold text-slate-900 shadow shadow-amber-200/40 transition hover:bg-amber-400"
                  >
                    新增 KOL
                  </button>
              </>
            </div>
          </div>
          {partners.length === 0 ? (
            <p className="rounded-xl border border-stone-200/90 px-4 py-12 text-center text-sm text-stone-500">
              尚無合作夥伴資料
            </p>
          ) : (
            <PartnersMasterDetail
              listPartners={partnersListPageRows}
              totalCount={partnersFilteredForList.length}
              selectedPartner={selectedPartner}
              onSelectPartner={(pt) => setSelectedPartnerId(pt.PartnerID ?? null)}
              onEditPartner={openPartnerEdit}
              onPartnerUpdated={handlePartnerAvatarUpdated}
              canDeletePartner={Boolean(canEditVisibility)}
              onDeletePartner={handleDeletePartner}
              editLogs={partnerEditLogs}
              editLogsLoading={partnerEditLogsLoading}
              gradeTabs={partnersGradeTabs}
              gradeFilter={partnersGradeFilter}
              onGradeFilterChange={(v) => {
                setPartnersGradeFilter(v);
                setPartnersCategory1Filter("all");
                setPartnersCategory2Filter("all");
              }}
              category1Tabs={partnersCategory1Tabs}
              category1Filter={partnersCategory1Filter}
              onCategory1FilterChange={(v) => {
                setPartnersCategory1Filter(v);
                setPartnersCategory2Filter("all");
              }}
              category2Tabs={partnersCategory2Tabs}
              category2Filter={partnersCategory2Filter}
              onCategory2FilterChange={setPartnersCategory2Filter}
              showCategory2={partnersCategory1Filter !== "all"}
              listPage={partnersListPage}
              listPageCount={partnersListPageCount}
              listPageSafe={partnersListPageSafe}
              listPageSize={partnersListPageSize}
              onListPageChange={setPartnersListPage}
              onListPageSizeChange={setPartnersListPageSize}
              columnLabels={tableColumnLabels.partners ?? {}}
              mobileDetailOpen={partnerDetailMobileOpen}
              onMobileDetailOpenChange={setPartnerDetailMobileOpen}
            />
          )}
        </section>
        )}

        {/* 任務 */}
        {activeSection === "tasks" && (
        <section className="rounded-2xl border border-stone-200/90 bg-white/90 p-4 shadow-xl ring-1 ring-amber-100/60 sm:p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-xl font-bold tracking-tight text-stone-900">任務</h2>
            <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2">
              <div className="flex shrink-0 rounded-lg border border-amber-200 bg-amber-50/90 p-0.5 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setTasksLifecycleTab("in_progress")}
                  className={`rounded-md px-3 py-1.5 transition ${
                    tasksLifecycleTab === "in_progress" ? "bg-amber-500 text-slate-900 shadow-sm" : "text-stone-600 hover:text-stone-900"
                  }`}
                >
                  進行中
                  <span className="ml-1 tabular-nums text-[10px] opacity-80">({tasksLifecycleCounts.inProgress})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTasksLifecycleTab("completed")}
                  className={`rounded-md px-3 py-1.5 transition ${
                    tasksLifecycleTab === "completed" ? "bg-amber-500 text-slate-900 shadow-sm" : "text-stone-600 hover:text-stone-900"
                  }`}
                >
                  已完成
                  <span className="ml-1 tabular-nums text-[10px] opacity-80">({tasksLifecycleCounts.completed})</span>
                </button>
              </div>
              <div className="flex shrink-0 rounded-lg border border-stone-200 bg-stone-50/90 p-0.5 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setTasksAssigneeScope("all")}
                  className={`rounded-md px-3 py-1.5 transition ${
                    tasksAssigneeScope === "all" ? "bg-amber-500 text-slate-900 shadow-sm" : "text-stone-600 hover:text-stone-900"
                  }`}
                >
                  全部
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTasksAssigneeScope("mine");
                    setTasksSectionViewMode("list");
                    setWorkloadDrill(null);
                  }}
                  className={`rounded-md px-3 py-1.5 transition ${
                    tasksAssigneeScope === "mine" ? "bg-amber-500 text-slate-900 shadow-sm" : "text-stone-600 hover:text-stone-900"
                  }`}
                  title="只顯示任務負責人為您的姓名或 Email 的任務"
                >
                  指派給我
                </button>
              </div>
              {canManageTaskWorkloadView && (
                <div className="flex shrink-0 rounded-lg border border-amber-200 bg-amber-50/90 p-0.5 text-xs font-semibold">
                  <button
                    type="button"
                    onClick={() => setTasksSectionViewMode("list")}
                    className={`rounded-md px-3 py-1.5 transition ${tasksSectionViewMode === "list" ? "bg-amber-500 text-slate-900 shadow-sm" : "text-stone-600 hover:text-stone-900"}`}
                  >
                    列表
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTasksAssigneeScope("all");
                      setTasksSectionViewMode("byAssignee");
                    }}
                    disabled={tasksLifecycleTab !== "in_progress"}
                    className={`rounded-md px-3 py-1.5 transition ${tasksSectionViewMode === "byAssignee" ? "bg-amber-500 text-slate-900 shadow-sm" : "text-stone-600 hover:text-stone-900"} disabled:cursor-not-allowed disabled:opacity-40`}
                  >
                    依員工
                  </button>
                </div>
              )}
              <input
                type="text"
                value={tasksSearch}
                onChange={(e) => setTasksSearch(e.target.value)}
                placeholder="搜尋專案名稱、任務、負責人、到期日…"
                className="w-full min-w-0 max-w-60 rounded-full border border-stone-200 bg-stone-50 px-3.5 py-1.5 text-xs text-stone-800 placeholder:text-stone-500 focus:border-amber-500/60 focus:outline-none"
              />
              <label className="flex shrink-0 items-center gap-1.5 text-xs text-stone-600">
                <span className="whitespace-nowrap font-semibold">排序</span>
                <select
                  value={tasksSortMode}
                  onChange={(e) => setTasksSortMode(e.target.value as TasksSortMode)}
                  className="rounded-lg border border-stone-200 bg-stone-50 px-2 py-1.5 text-xs font-medium text-stone-800 focus:border-amber-500/60 focus:outline-none"
                >
                  {TASKS_SORT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>
          {canManageTaskWorkloadView && tasksSectionViewMode === "byAssignee" && tasksLifecycleTab === "in_progress" ? (
            <div className="rounded-xl border border-amber-200/80 bg-amber-50/50 p-4">
              <p className="mb-3 text-xs leading-relaxed text-stone-600">
                依「② 資料可見規則」與上方搜尋結果，彙總每位負責人<strong>未完成</strong>任務數。
                <strong className="text-amber-900">即將到期</strong>：今天起算 {TASK_DUE_SOON_DAYS} 天內（含當天）；<strong className="text-red-800">已逾期</strong>：超過到期日仍未完成。
              </p>
              {taskWorkloadByAssignee.length === 0 ? (
                <p className="text-sm text-stone-500">無符合資料</p>
              ) : (
                <div className="overflow-x-auto rounded-lg border border-stone-200/90 bg-white/90">
                  <table className="min-w-full divide-y divide-stone-200 text-sm">
                    <thead className="bg-stone-100">
                      <tr>
                        <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-amber-800">負責人</th>
                        <th className="px-4 py-3 text-center text-xs font-bold uppercase tracking-wider text-stone-600">進行中</th>
                        <th className="px-4 py-3 text-center text-xs font-bold uppercase tracking-wider text-amber-800">即將到期</th>
                        <th className="px-4 py-3 text-center text-xs font-bold uppercase tracking-wider text-red-800">已逾期</th>
                        <th className="px-4 py-3 text-center text-xs font-bold uppercase tracking-wider text-stone-500">未設到期日</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100 bg-white">
                      {taskWorkloadByAssignee.map((row) => {
                        const drillOpen =
                          workloadDrill?.assigneeLabel === row.assigneeLabel && workloadDrill?.kind === "open";
                        const drillSoon =
                          workloadDrill?.assigneeLabel === row.assigneeLabel && workloadDrill?.kind === "soon";
                        const drillOver =
                          workloadDrill?.assigneeLabel === row.assigneeLabel && workloadDrill?.kind === "overdue";
                        const drillNoDue =
                          workloadDrill?.assigneeLabel === row.assigneeLabel && workloadDrill?.kind === "noDue";
                        const cellBtn =
                          "min-w-[2.5rem] rounded-md px-2 py-1 transition disabled:cursor-not-allowed disabled:opacity-40";
                        return (
                          <tr key={row.assigneeLabel} className="hover:bg-amber-50/50">
                            <td className="whitespace-nowrap px-4 py-3 font-medium text-stone-800">{row.assigneeLabel}</td>
                            <td className="px-2 py-2 text-center tabular-nums text-stone-700">
                              <button
                                type="button"
                                disabled={row.open <= 0}
                                onClick={() =>
                                  setWorkloadDrill((prev) =>
                                    prev?.assigneeLabel === row.assigneeLabel && prev.kind === "open"
                                      ? null
                                      : { assigneeLabel: row.assigneeLabel, kind: "open" }
                                  )
                                }
                                className={`${cellBtn} ${drillOpen ? "bg-stone-200 font-semibold ring-2 ring-amber-400/70" : "hover:bg-stone-100"}`}
                              >
                                {row.open}
                              </button>
                            </td>
                            <td className="px-2 py-2 text-center tabular-nums font-semibold text-amber-800">
                              <button
                                type="button"
                                disabled={row.soon <= 0}
                                onClick={() =>
                                  setWorkloadDrill((prev) =>
                                    prev?.assigneeLabel === row.assigneeLabel && prev.kind === "soon"
                                      ? null
                                      : { assigneeLabel: row.assigneeLabel, kind: "soon" }
                                  )
                                }
                                className={`${cellBtn} ${drillSoon ? "bg-amber-100 font-semibold ring-2 ring-amber-500/80" : "hover:bg-amber-50"}`}
                              >
                                {row.soon}
                              </button>
                            </td>
                            <td className="px-2 py-2 text-center tabular-nums font-semibold text-red-700">
                              <button
                                type="button"
                                disabled={row.overdue <= 0}
                                onClick={() =>
                                  setWorkloadDrill((prev) =>
                                    prev?.assigneeLabel === row.assigneeLabel && prev.kind === "overdue"
                                      ? null
                                      : { assigneeLabel: row.assigneeLabel, kind: "overdue" }
                                  )
                                }
                                className={`${cellBtn} ${drillOver ? "bg-red-50 font-semibold ring-2 ring-red-400/70" : "hover:bg-red-50/80"}`}
                              >
                                {row.overdue}
                              </button>
                            </td>
                            <td className="px-2 py-2 text-center tabular-nums text-stone-500">
                              <button
                                type="button"
                                disabled={row.noDueOpen <= 0}
                                onClick={() =>
                                  setWorkloadDrill((prev) =>
                                    prev?.assigneeLabel === row.assigneeLabel && prev.kind === "noDue"
                                      ? null
                                      : { assigneeLabel: row.assigneeLabel, kind: "noDue" }
                                  )
                                }
                                className={`${cellBtn} ${drillNoDue ? "bg-stone-100 font-semibold ring-2 ring-stone-400/70" : "hover:bg-stone-100"}`}
                              >
                                {row.noDueOpen}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {workloadDrill && (
                <div className="mt-4 rounded-lg border border-amber-200/90 bg-white/95 p-4 shadow-sm">
                  <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-amber-900">
                        {workloadDrill.assigneeLabel}
                        <span className="mx-1.5 text-stone-400">·</span>
                        {workloadDrillKindLabel(workloadDrill.kind)}
                        <span className="ml-2 font-normal text-stone-500">（{workloadDrillTasks.length} 筆）</span>
                      </h3>
                      <p className="mt-1 text-xs text-stone-500">點列可開啟任務完整編輯；再點同一數字可收合。</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setWorkloadDrill(null)}
                      className="shrink-0 rounded-lg border border-stone-200 bg-stone-50 px-3 py-1.5 text-xs font-semibold text-stone-600 transition hover:bg-amber-50 hover:text-amber-900"
                    >
                      收合
                    </button>
                  </div>
                  {workloadDrillTasks.length === 0 ? (
                    <p className="text-sm text-stone-500">目前無符合的任務（可能資料已更新）。</p>
                  ) : (
                    <div className="max-h-[min(360px,50vh)] overflow-y-auto overflow-x-auto rounded-md border border-stone-100">
                      <table className="min-w-full divide-y divide-stone-100 text-sm">
                        <thead className="sticky top-0 bg-stone-50">
                          <tr>
                            <th className="px-3 py-2 text-left text-xs font-semibold text-stone-600">任務</th>
                            <th className="px-3 py-2 text-left text-xs font-semibold text-stone-600">專案名稱</th>
                            <th className="px-3 py-2 text-center text-xs font-semibold text-stone-600">到期日</th>
                            <th className="px-3 py-2 text-left text-xs font-semibold text-stone-600">任務類型</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-50 bg-white">
                          {workloadDrillTasks.map((t, idx) => {
                            const dueHint = formatTaskDueShortHint(t);
                            const dueStatus = getTaskDueUiStatus(t.任務完成, t.到期日);
                            return (
                            <tr
                              key={t.任務ID ?? idx}
                              className="cursor-pointer transition hover:bg-amber-50/80"
                              onClick={() => setSelectedTask(t)}
                            >
                              <td className="max-w-[200px] px-3 py-2.5 font-medium text-stone-900">
                                <span className="line-clamp-2">{t.任務 ?? "—"}</span>
                              </td>
                              <td className="min-w-[12rem] max-w-[20rem] px-3 py-2.5 text-stone-600">
                                <span className="break-words whitespace-normal leading-snug">{t.專案名稱 ?? "—"}</span>
                              </td>
                              <td className="whitespace-nowrap px-3 py-2.5 text-center text-xs tabular-nums">
                                <span
                                  className={
                                    dueStatus === "overdue"
                                      ? "font-semibold text-red-700"
                                      : dueStatus === "soon"
                                        ? "font-semibold text-amber-800"
                                        : "text-stone-700"
                                  }
                                >
                                  {formatTaskDueYmd(t.到期日)}
                                  {dueHint ? (
                                    <span className="ml-1 text-[10px] font-normal text-stone-500">{dueHint}</span>
                                  ) : null}
                                </span>
                              </td>
                              <td className="whitespace-nowrap px-3 py-2.5 text-stone-600">{t.任務類型 ?? "—"}</td>
                            </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <>
          {/* 小螢幕：任務卡片 */}
          <div className="space-y-3 md:hidden">
            {filteredTasks.length === 0 ? (
              <p className="rounded-xl border border-stone-200/90 px-4 py-8 text-center text-stone-500">尚無任務資料（請在大總表展開專案後新增任務）</p>
            ) : tasksForSection.length === 0 ? (
              <p className="rounded-xl border border-stone-200/90 px-4 py-8 text-center text-stone-500">
                目前沒有指派給您的任務
              </p>
            ) : tasksLifecycleFilteredList.length === 0 ? (
              <p className="rounded-xl border border-stone-200/90 px-4 py-8 text-center text-stone-500">
                {tasksAssigneeScope === "mine"
                  ? tasksLifecycleTab === "in_progress"
                    ? "目前沒有指派給您的進行中任務"
                    : "目前沒有指派給您的已完成任務"
                  : tasksLifecycleTab === "in_progress"
                    ? "目前沒有進行中任務"
                    : "目前沒有已完成任務"}
              </p>
            ) : searchedTasks.length === 0 ? (
              <p className="rounded-xl border border-stone-200/90 px-4 py-8 text-center text-stone-500">沒有符合搜尋結果</p>
            ) : (
              visibleTasksRows.map((t, i) => (
                <div
                  key={t.任務ID ?? i}
                  className="cursor-pointer rounded-xl border border-stone-200/90 bg-amber-50/50 p-4 transition hover:bg-amber-50/80"
                  onClick={() => setSelectedTask(t)}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-stone-900">{t.任務 ?? "—"}</p>
                      <p className="mt-0.5 flex items-start gap-1.5 text-xs text-stone-500" onClick={(e) => e.stopPropagation()}>
                        <span className="min-w-0 break-words whitespace-normal leading-snug">{t.專案名稱 ?? "—"}</span>
                        <TaskProjectInfoButton
                          project={masterByProjectId.get(String(t.專案ID ?? "").trim())}
                          showAmounts={canViewMasterAmountsForRow(masterByProjectId.get(String(t.專案ID ?? "").trim()))}
                        />
                      </p>
                    </div>
                    <span className={`shrink-0 rounded px-2 py-0.5 text-xs ${t.任務完成 ? "bg-amber-100 text-amber-800" : "bg-stone-200 text-stone-500"}`}>{t.任務完成 ? "已完成" : "進行中"}</span>
                    <TaskDeleteButton
                      task={t}
                      deleting={deletingTaskId === t.任務ID}
                      onRequestDelete={() => setPendingDeleteTask(t)}
                    />
                  </div>
                  <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-stone-500" onClick={(e) => e.stopPropagation()}>
                    <span>開始：{formatTaskDisplayTime(t.開始時間)}</span>
                    <span>完成：{formatTaskDisplayTime(t.完成時間)}</span>
                  </div>
                  <p className="mt-1 text-[11px] text-stone-600" onClick={(e) => e.stopPropagation()}>
                    到期日：
                    <span
                      className={
                        getTaskDueUiStatus(t.任務完成, t.到期日) === "overdue"
                          ? "font-semibold text-red-700"
                          : getTaskDueUiStatus(t.任務完成, t.到期日) === "soon"
                            ? "font-semibold text-amber-800"
                            : ""
                      }
                    >
                      {formatTaskDueYmd(t.到期日)}
                    </span>
                  </p>
                  <div className="mt-2" onClick={(e) => e.stopPropagation()}>
                    <TaskCompleteActions
                      task={t}
                      busy={taskCompleteBusyId === t.任務ID}
                      onToggleComplete={toggleTaskComplete}
                      onCompleteAndAssignNext={openCompleteAndAssignNext}
                    />
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2" onClick={(e) => e.stopPropagation()}>
                    <span className="text-xs text-stone-500">任務類型</span>
                    <select
                      value={t.任務類型 ?? ""}
                      onChange={async (e) => {
                        if (!t.任務ID) return;
                        const next = e.target.value.trim();
                        try {
                          const res = await fetch("/api/tasks", {
                            method: "PATCH",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ 任務ID: t.任務ID, 任務類型: next || null }),
                          });
                          const data = (await safeResJson(res)) as { ok?: boolean; task?: TaskRow };
                          if (res.ok && data.ok) setTasks((prev) => prev.map((x) => (x.任務ID === t.任務ID ? data.task! : x)));
                        } catch {
                          /* 忽略 */
                        }
                      }}
                      disabled={!t.任務ID}
                      className="min-w-0 max-w-full flex-1 rounded-lg border border-stone-300 bg-white px-2 py-1.5 text-xs font-medium text-stone-700 focus:border-amber-400/70 focus:outline-none disabled:opacity-50"
                    >
                      <option value="">—</option>
                      {taskTypeOptions.map((o) => (
                        <option key={o} value={o}>
                          {o}
                        </option>
                      ))}
                      {t.任務類型 && !taskTypeOptions.includes(t.任務類型) ? (
                        <option value={t.任務類型}>{t.任務類型}</option>
                      ) : null}
                    </select>
                  </div>
                  <p className="mt-2 text-xs text-stone-500">負責人：{t.任務負責人 ?? "—"}</p>
                </div>
              ))
            )}
          </div>
          {/* 大螢幕：表格 */}
          <div className="hidden overflow-x-auto rounded-xl border border-stone-200/90 md:block">
            <table className="min-w-full divide-y divide-stone-200">
              <thead className="bg-stone-100">
                <tr>
                  {tasksVisibleCols.map((k) => (
                    <th
                      key={k}
                      className={
                        k === "專案ID"
                          ? "px-4 py-3.5 text-left text-xs font-bold uppercase tracking-wider text-amber-800"
                          : k === "任務完成" || k === "開始時間" || k === "完成時間"
                            ? "px-4 py-3.5 text-center text-xs font-bold uppercase tracking-wider text-stone-600"
                            : "px-4 py-3.5 text-left text-xs font-bold uppercase tracking-wider text-stone-600"
                      }
                    >
                      {tableColumnLabels.tasks?.[k] ?? k}
                    </th>
                  ))}
                  <th className="px-4 py-3.5 text-center text-xs font-bold uppercase tracking-wider text-stone-500 w-14">
                    刪除
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-200 bg-amber-50/40">
                {filteredTasks.length === 0 ? (
                  <tr>
                    <td colSpan={(tasksVisibleCols.length || 6) + 1} className="px-4 py-8 text-center text-base font-medium text-stone-500">
                      尚無任務資料（請在大總表展開專案後新增任務）
                    </td>
                  </tr>
                ) : tasksForSection.length === 0 ? (
                  <tr>
                    <td colSpan={(tasksVisibleCols.length || 6) + 1} className="px-4 py-8 text-center text-base font-medium text-stone-500">
                      目前沒有指派給您的任務
                    </td>
                  </tr>
                ) : tasksLifecycleFilteredList.length === 0 ? (
                  <tr>
                    <td colSpan={(tasksVisibleCols.length || 6) + 1} className="px-4 py-8 text-center text-base font-medium text-stone-500">
                      {tasksAssigneeScope === "mine"
                        ? tasksLifecycleTab === "in_progress"
                          ? "目前沒有指派給您的進行中任務"
                          : "目前沒有指派給您的已完成任務"
                        : tasksLifecycleTab === "in_progress"
                          ? "目前沒有進行中任務"
                          : "目前沒有已完成任務"}
                    </td>
                  </tr>
                ) : searchedTasks.length === 0 ? (
                  <tr>
                    <td colSpan={(tasksVisibleCols.length || 6) + 1} className="px-4 py-8 text-center text-base font-medium text-stone-500">
                      沒有符合搜尋結果
                    </td>
                  </tr>
                ) : (
                  visibleTasksRows.map((t, i) => (
                    <tr
                      key={t.任務ID ?? i}
                      className="cursor-pointer transition hover:bg-amber-50/80"
                      onClick={() => setSelectedTask(t)}
                    >
                      {tasksVisibleCols.map((k) => {
                        if (k === "專案ID") {
                          return (
                            <td key={k} className="whitespace-nowrap px-4 py-3.5 text-xs font-normal text-stone-500" title={t.專案ID}>{t.專案ID ? "SDH-…" : "—"}</td>
                          );
                        }
                        if (k === "任務") {
                          const taskTitle = t.任務 ?? "—";
                          return (
                            <td key={k} className="max-w-[280px] px-4 py-3.5">
                              <span className="block min-w-0 truncate text-sm font-medium text-stone-900" title={taskTitle !== "—" ? taskTitle : undefined}>
                                {taskTitle}
                              </span>
                            </td>
                          );
                        }
                        if (k === "到期日") {
                          const ymd = t.到期日;
                          const st = getTaskDueUiStatus(t.任務完成, ymd);
                          const cls =
                            st === "overdue"
                              ? "text-red-700"
                              : st === "soon"
                                ? "text-amber-800"
                                : "text-stone-600";
                          const days = dueDaysFromToday(ymd);
                          const hint =
                            days === null || t.任務完成
                              ? ""
                              : days < 0
                                ? `逾期 ${-days} 天`
                                : days <= TASK_DUE_SOON_DAYS
                                  ? `剩 ${days} 天`
                                  : "";
                          return (
                            <td key={k} className={`whitespace-nowrap px-4 py-3.5 text-xs tabular-nums ${cls}`}>
                              <span className="font-medium">{formatTaskDueYmd(ymd)}</span>
                              {hint ? (
                                <span className="ml-1 text-[10px] font-normal text-stone-500">{hint}</span>
                              ) : null}
                            </td>
                          );
                        }
                        if (k === "開始時間" || k === "完成時間") {
                          const raw = k === "開始時間" ? t.開始時間 : t.完成時間;
                          return (
                            <td key={k} className="whitespace-nowrap px-4 py-3.5 text-center text-xs tabular-nums text-stone-600">
                              {formatTaskDisplayTime(raw)}
                            </td>
                          );
                        }
                        if (k === "任務類型") {
                          const val = t.任務類型 ?? "";
                          const showOrphan = Boolean(val && !taskTypeOptions.includes(val));
                          return (
                            <td key={k} className="whitespace-nowrap px-4 py-3.5" onClick={(e) => e.stopPropagation()}>
                              <select
                                value={val}
                                onChange={async (e) => {
                                  if (!t.任務ID) return;
                                  const next = e.target.value.trim();
                                  try {
                                    const res = await fetch("/api/tasks", {
                                      method: "PATCH",
                                      headers: { "Content-Type": "application/json" },
                                      body: JSON.stringify({ 任務ID: t.任務ID, 任務類型: next || null }),
                                    });
                                    const data = (await safeResJson(res)) as { ok?: boolean; task?: TaskRow };
                                    if (res.ok && data.ok) setTasks((prev) => prev.map((x) => (x.任務ID === t.任務ID ? data.task! : x)));
                                  } catch {
                                    /* 忽略 */
                                  }
                                }}
                                disabled={!t.任務ID}
                                className="max-w-[220px] rounded-lg border border-stone-300 bg-white px-2 py-1.5 text-sm font-medium text-stone-700 focus:border-amber-400/70 focus:outline-none disabled:opacity-50"
                              >
                                <option value="">—</option>
                                {taskTypeOptions.map((o) => (
                                  <option key={o} value={o}>
                                    {o}
                                  </option>
                                ))}
                                {showOrphan ? <option value={val}>{val}</option> : null}
                              </select>
                            </td>
                          );
                        }
                        if (k === "任務負責人") {
                          return (
                            <td key={k} className="whitespace-nowrap px-4 py-3.5 text-sm font-medium text-stone-600">
                              <span className="inline-flex items-center gap-1.5">
                                {t.任務負責人 ?? "—"}
                                {t.任務負責人 && t.任務ID && (
                                  <button
                                    type="button"
                                    onClick={async (e) => {
                                      e.stopPropagation();
                                      if (!t.任務ID) return;
                                      setRemindingTaskId(t.任務ID);
                                      try {
                                        const res = await fetch("/api/tasks/remind", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ 任務ID: t.任務ID }) });
                                        const data = (await safeResJson(res)) as { ok?: boolean };
                                        if (res.ok && data.ok) { /* 可選：toast */ }
                                      } finally { setRemindingTaskId(null); }
                                    }}
                                    disabled={remindingTaskId === t.任務ID}
                                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border border-stone-300 bg-stone-50 text-stone-500 transition hover:border-amber-300 hover:bg-amber-50 hover:text-amber-800 disabled:opacity-50"
                                    title="發信提醒"
                                  >
                                    {remindingTaskId === t.任務ID ? <span className="h-3 w-3 animate-spin rounded-full border-2 border-amber-400 border-t-transparent" /> : <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" /></svg>}
                                  </button>
                                )}
                              </span>
                            </td>
                          );
                        }
                        if (k === "備註") {
                          const note = String(t.備註 ?? "").trim();
                          return (
                            <td key={k} className="max-w-[200px] px-4 py-3.5 text-sm text-stone-600" title={note || undefined}>
                              <span className="line-clamp-2 break-words">{note || "—"}</span>
                            </td>
                          );
                        }
                        if (k === "任務完成") {
                          return (
                            <td key={k} className="min-w-[8rem] px-2 py-2.5 text-center align-middle" onClick={(e) => e.stopPropagation()}>
                              <TaskCompleteActions
                                task={t}
                                compact
                                busy={taskCompleteBusyId === t.任務ID}
                                onToggleComplete={toggleTaskComplete}
                                onCompleteAndAssignNext={openCompleteAndAssignNext}
                              />
                            </td>
                          );
                        }
                        const val = (t as unknown as Record<string, unknown>)[k];
                        const str = String(val ?? "—");
                        if (k === "專案名稱") {
                          return (
                            <td key={k} className="min-w-[12rem] max-w-[22rem] px-4 py-3.5 text-sm font-medium text-stone-600" title={str}>
                              <span className="flex min-w-0 items-start gap-1.5">
                                <span className="min-w-0 break-words whitespace-normal leading-snug">{str}</span>
                                <TaskProjectInfoButton
                                  project={masterByProjectId.get(String(t.專案ID ?? "").trim())}
                                  showAmounts={canViewMasterAmountsForRow(
                                    masterByProjectId.get(String(t.專案ID ?? "").trim())
                                  )}
                                />
                              </span>
                            </td>
                          );
                        }
                        return (
                          <td key={k} className={k === "任務" ? "max-w-[240px] truncate px-4 py-3.5 text-sm font-medium text-stone-900" : "whitespace-nowrap px-4 py-3.5 text-sm font-medium text-stone-600"} title={k === "任務" ? str : undefined}>
                            {str}
                          </td>
                        );
                      })}
                      <td className="px-4 py-3.5 text-center" onClick={(e) => e.stopPropagation()}>
                        <TaskDeleteButton
                          task={t}
                          deleting={deletingTaskId === t.任務ID}
                          onRequestDelete={() => setPendingDeleteTask(t)}
                        />
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          {searchedTasks.length > visibleTasksRows.length && (
            <p className="mt-2 text-right text-xs text-stone-500">載入中 {visibleTasksRows.length} / {searchedTasks.length}</p>
          )}
            </>
          )}
        </section>
        )}

        {/* 分潤表 */}
        {activeSection === "payout" && (
        <section className="rounded-2xl border border-stone-200/90 bg-white/90 p-4 shadow-xl ring-1 ring-amber-100/60 sm:p-6">
          <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <div>
              <h2 className="text-xl font-bold tracking-tight text-stone-900">分潤表</h2>
              <p className="mt-1 max-w-2xl text-xs text-stone-500">
                「廠商預計付款日」由大總表專案編輯。廠商是否已付款以財務表的「廠商付款日期」為準，分潤列上的同名欄位只是副本。有分潤匯款日則歸入「已分潤」。要提領時切到「待分潤」，直接勾選下面列表裡自己的列。
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap gap-1 rounded-xl border border-stone-200 bg-amber-50/90 p-1">
              {(
                [
                  { key: "pending_vendor" as const, label: "待結帳" },
                  { key: "pending_payout" as const, label: "待分潤" },
                  { key: "settled" as const, label: "已分潤" },
                ] as const
              ).map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setPayoutWorkflowTab(key)}
                  className={`rounded-lg px-3 py-2 text-xs font-semibold transition ${
                    payoutWorkflowTab === key ? "bg-amber-500 text-slate-900 shadow shadow-amber-200/40" : "text-stone-500 hover:text-stone-900"
                  }`}
                >
                  {label}
                  <span className="ml-1 tabular-nums text-[10px] opacity-80">
                    (
                    {key === "pending_vendor"
                      ? payoutWorkflowCounts.pending_vendor
                      : key === "pending_payout"
                        ? payoutWorkflowCounts.pending_payout
                        : payoutWorkflowCounts.settled}
                    )
                  </span>
                </button>
              ))}
            </div>
          </div>
          {payoutResyncNotice && (
            <p className="mb-3 rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-900">{payoutResyncNotice}</p>
          )}
          {filteredPayout.length === 0 ? (
            <p className="rounded-xl border border-stone-200/90 px-4 py-8 text-center text-stone-500">尚無分潤表資料</p>
          ) : (
            <>
              <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
                <div className="group relative overflow-hidden rounded-2xl border border-stone-200/70 bg-gradient-to-br from-white via-stone-50/80 to-stone-100/60 px-3 py-3.5 shadow-[0_12px_40px_-12px_rgba(120,113,108,0.35)] ring-1 ring-stone-200/50 transition duration-300 hover:-translate-y-1 hover:shadow-[0_20px_50px_-12px_rgba(120,113,108,0.45)] sm:px-4 sm:py-4">
                  <div className="pointer-events-none absolute -right-8 -top-10 h-28 w-28 rounded-full bg-stone-300/25 blur-2xl transition duration-500 group-hover:bg-stone-400/30" />
                  <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-stone-400 via-stone-300 to-amber-200/80" />
                  <div className="relative">
                    <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-stone-500">待結帳金額合計</p>
                    <p className="mt-2 bg-gradient-to-br from-stone-800 to-stone-600 bg-clip-text text-xl font-extrabold tabular-nums tracking-tight text-transparent sm:text-2xl">{formatAmount(String(Math.round(payoutPendingVendorAmountSum)))}</p>
                    <p className="mt-1 text-[10px] font-medium text-stone-400">{payoutWorkflowCounts.pending_vendor} 筆 · 廠商未付款</p>
                  </div>
                </div>
                <div className="group relative overflow-hidden rounded-2xl border border-amber-200/70 bg-gradient-to-br from-amber-50/95 via-white to-orange-50/50 px-3 py-3.5 shadow-[0_12px_40px_-12px_rgba(245,158,11,0.35)] ring-1 ring-amber-200/60 transition duration-300 hover:-translate-y-1 hover:shadow-[0_20px_50px_-10px_rgba(245,158,11,0.45)] sm:px-4 sm:py-4">
                  <div className="pointer-events-none absolute -right-6 -top-8 h-32 w-32 rounded-full bg-amber-400/30 blur-3xl transition duration-500 group-hover:bg-amber-400/45" />
                  <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-amber-500 via-orange-400 to-amber-300" />
                  <div className="relative">
                    <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-amber-900/80">待分潤筆數</p>
                    <p className="mt-2 bg-gradient-to-br from-amber-900 to-orange-700 bg-clip-text text-2xl font-extrabold tabular-nums tracking-tight text-transparent sm:text-3xl">{payoutWorkflowCounts.pending_payout}</p>
                    <p className="mt-1 text-[10px] font-medium text-amber-800/70">廠商已付、待匯分潤</p>
                  </div>
                </div>
                <div className="group relative overflow-hidden rounded-2xl border border-emerald-200/70 bg-gradient-to-br from-emerald-50/90 via-white to-teal-50/40 px-3 py-3.5 shadow-[0_12px_40px_-12px_rgba(16,185,129,0.3)] ring-1 ring-emerald-200/55 transition duration-300 hover:-translate-y-1 hover:shadow-[0_20px_50px_-10px_rgba(16,185,129,0.4)] sm:px-4 sm:py-4">
                  <div className="pointer-events-none absolute -right-6 -top-8 h-32 w-32 rounded-full bg-emerald-400/25 blur-3xl transition duration-500 group-hover:bg-emerald-400/40" />
                  <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-emerald-500 via-teal-400 to-emerald-300" />
                  <div className="relative">
                    <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-emerald-900/80">已分潤金額合計</p>
                    <p className="mt-2 bg-gradient-to-br from-emerald-900 to-teal-700 bg-clip-text text-xl font-extrabold tabular-nums tracking-tight text-transparent sm:text-2xl">{formatAmount(String(Math.round(payoutSettledAmountSum)))}</p>
                    <p className="mt-1 text-[10px] font-medium text-emerald-800/65">僅「已分潤」列加總</p>
                  </div>
                </div>
                <div className="group relative overflow-hidden rounded-2xl border border-amber-300/80 bg-gradient-to-br from-amber-100/90 via-amber-50 to-orange-100/60 px-3 py-3.5 shadow-[0_14px_44px_-12px_rgba(217,119,6,0.4)] ring-2 ring-amber-300/50 transition duration-300 hover:-translate-y-1 hover:shadow-[0_22px_56px_-10px_rgba(217,119,6,0.5)] sm:px-4 sm:py-4">
                  <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_80%_60%_at_100%_0%,rgba(251,191,36,0.35),transparent_55%)] opacity-90" />
                  <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-amber-600 via-orange-500 to-amber-400" />
                  <div className="relative">
                    <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-amber-950/90">待分潤金額合計</p>
                    <p className="mt-2 bg-gradient-to-br from-amber-950 to-orange-900 bg-clip-text text-xl font-extrabold tabular-nums tracking-tight text-transparent sm:text-2xl">{formatAmount(String(Math.round(payoutPendingPayoutAmountSum)))}</p>
                    <p className="mt-1 text-[10px] font-semibold text-amber-950/65">僅「待分潤」列加總</p>
                  </div>
                </div>
              </div>
              <ListAmountSummary count={searchedPayout.length} amount={payoutListTotal} label="分潤金額合計" />
              {payoutWorkflowTab === "settled" && payoutSettledDayGroups.length > 0 && (
                <div className="mb-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {payoutSettledDayGroups.map((group) => (
                    <div key={group.date} className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/80 px-4 py-3">
                      <div>
                        <p className="text-[10px] font-bold tracking-wide text-emerald-800">匯款日</p>
                        <p className="text-base font-bold tabular-nums text-stone-900">{group.date}</p>
                      </div>
                      <div className="text-right">
                        <p className="text-[10px] font-medium text-emerald-800">{group.rows.length} 筆</p>
                        <p className="text-lg font-bold tabular-nums text-emerald-950">{formatAmount(String(Math.round(group.total)))}</p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  {showPayoutClaimChecks ? (
                    <>
                      <button
                        type="button"
                        disabled={!canMutate || payoutClaiming || selectedClaimRows.length === 0}
                        onClick={() => void submitMyPayoutClaim("claim", selectedClaimRows.map((r) => String(r.id ?? "")).filter(Boolean))}
                        className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-900 transition hover:bg-amber-400 disabled:opacity-50"
                      >
                        {payoutClaiming
                          ? "處理中…"
                          : isPreviewMode
                            ? "預覽無法代為提領"
                            : `提出提領（${selectedClaimRows.length} 筆 ${formatAmount(String(Math.round(selectedClaimAmount)))}）`}
                      </button>
                      {myPayoutClaim && myPayoutClaim.applied.length > 0 && (
                        <button
                          type="button"
                          disabled={!canMutate || payoutClaiming || selectedWithdrawRows.length === 0}
                          onClick={() => void submitMyPayoutClaim("withdraw", selectedWithdrawRows.map((r) => String(r.id ?? "")).filter(Boolean))}
                          className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 transition hover:bg-stone-50 disabled:opacity-50"
                        >
                          {isPreviewMode
                            ? "預覽無法撤回"
                            : `撤回已選（${selectedWithdrawRows.length} 筆 ${formatAmount(String(Math.round(selectedWithdrawAmount)))}）`}
                        </button>
                      )}
                    </>
                  ) : myPayoutClaim && myPayoutClaim.claimable.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => setPayoutWorkflowTab("pending_payout")}
                      className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-900 transition hover:bg-amber-400"
                    >
                      到待分潤勾選提領（{myPayoutClaim.claimable.length} 筆 {formatAmount(String(Math.round(myPayoutClaim.claimableAmount)))}）
                    </button>
                  ) : null}
                  {payoutClaimNotice && <span className="text-xs text-stone-700">{payoutClaimNotice}</span>}
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  {canEditVisibility && (
                    <button
                      type="button"
                      disabled={payoutResyncing}
                      onClick={() => void resyncAllPayoutAmounts()}
                      className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 transition hover:bg-amber-100 disabled:opacity-60"
                    >
                      {payoutResyncing ? "重算中…" : "重算分潤金額"}
                    </button>
                  )}
                  <input
                    type="text"
                    value={payoutSearch}
                    onChange={(e) => setPayoutSearch(e.target.value)}
                    placeholder="搜尋專案ID、類型、領取人…"
                    className="w-full min-w-0 max-w-60 rounded-full border border-stone-200 bg-stone-50 px-3.5 py-1.5 text-xs text-stone-800 placeholder:text-stone-500 focus:border-amber-500/60 focus:outline-none"
                  />
                </div>
              </div>
              {/* 小螢幕：卡片式收納顯示（分潤金額為主、次要資訊、其他可摺疊） */}
              <div className="space-y-3 md:hidden">
                {searchedPayout.length === 0 ? (
                  <p className="rounded-xl border border-stone-200/90 px-4 py-8 text-center text-stone-500">
                    {deferredPayoutSearch.trim()
                      ? "沒有符合搜尋結果"
                      : "此階段目前沒有分潤列，可切換上方「待結帳／待分潤／已分潤」或至財務填寫廠商／員工日期。"}
                  </p>
                ) : (
                  visiblePayoutRows.map((row, i) => {
                    const r = row as unknown as Record<string, unknown>;
                    const cardKey = String(row.id ?? `payout-${i}`);
                    const isExpanded = expandedPayoutCardKey === cardKey;
                    const showAmt = payoutVisibleCols.includes("分潤金額");
                    const showPct = payoutVisibleCols.includes("分潤成數");
                    const showTitle = payoutVisibleCols.includes("專案名稱");
                    const detailKeys =
                      payoutWorkflowTab === "settled"
                        ? (["專案ID", "廠商預計付款日", "廠商付款日期", "分潤匯款日期", "專案營收", "專案總金額未稅", "分潤類型", "領取人"] as const)
                        : (["專案ID", "廠商預計付款日", "廠商付款日期", "專案營收", "專案總金額未稅", "分潤類型", "領取人"] as const);
                    const hasExpandable = detailKeys.some((k) => payoutVisibleCols.includes(k));
                    const claimKind = showPayoutClaimChecks ? payoutRowClaimKind(row) : null;
                    const claimChecked =
                      claimKind === "claim"
                        ? selectedPayoutClaimIds.includes(String(row.id ?? ""))
                        : claimKind === "withdraw"
                          ? selectedPayoutWithdrawIds.includes(String(row.id ?? ""))
                          : false;
                    return (
                      <div key={cardKey} className={`rounded-xl border p-4 ${claimChecked ? "border-amber-400 bg-amber-100/80" : "border-stone-200/90 bg-amber-50/50"}`}>
                        {showPayoutClaimChecks && (
                          <div className="mb-2">{claimKind ? (
                            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-stone-700">
                              <input
                                type="checkbox"
                                checked={claimChecked}
                                onChange={(e) => togglePayoutClaimId(claimKind, String(row.id ?? ""), e.target.checked)}
                                className="h-4 w-4 rounded border-stone-300 text-amber-500 focus:ring-amber-400"
                              />
                              <span>{claimKind === "withdraw" ? `已申請 ${row.提領申請日 ?? ""}` : "可提領"}</span>
                            </label>
                          ) : (
                            <span className="text-xs text-stone-300">—</span>
                          )}</div>
                        )}
                        {/* 主要：分潤金額（與 ③ 可見欄位一致，所有人同一套 UI） */}
                        {showAmt && (
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="text-xs font-semibold uppercase tracking-wider text-amber-800">分潤金額</span>
                            <span className="text-2xl font-bold tabular-nums text-amber-800">{formatAmount(String(r.分潤金額 ?? ""))}</span>
                          </div>
                        )}
                        {/* 次要：分潤成數、專案名稱 */}
                        {(showPct || showTitle) && (
                          <div className={`space-y-1 border-b border-stone-200/90 pb-3 ${showAmt ? "mt-3" : ""}`}>
                            {showPct && (
                              <p className="text-sm font-medium text-stone-600">
                                <span className="text-stone-500">分潤成數</span> <span className="text-amber-800">{String(r.分潤成數 ?? "—")}</span>
                              </p>
                            )}
                            {showTitle && (
                              <p className="truncate text-sm text-stone-600">
                                <span className="text-stone-500">專案</span>{" "}
                                <ClickableProjectName
                                  name={String(r.專案名稱 ?? "")}
                                  projectId={String(r.專案ID ?? "")}
                                  onOpen={openProjectDetailById}
                                />
                              </p>
                            )}
                            {payoutWorkflowTab === "settled" && (
                              <p className="text-sm font-medium text-stone-700">
                                <span className="text-stone-500">匯款日期</span> {String(row.分潤匯款日期 ?? "").trim() || "—"}
                              </p>
                            )}
                          </div>
                        )}
                        {payoutWorkflowTab === "settled" && !(showPct || showTitle) && (
                          <p className={`text-sm font-medium text-stone-700 ${showAmt ? "mt-3" : ""}`}>
                            <span className="text-stone-500">匯款日期</span> {String(row.分潤匯款日期 ?? "").trim() || "—"}
                          </p>
                        )}
                        {/* 可摺疊：其餘可見欄位 */}
                        {hasExpandable && (
                          <div className="mt-2">
                            <button
                              type="button"
                              onClick={() => setExpandedPayoutCardKey((k) => (k === cardKey ? null : cardKey))}
                              className="flex w-full items-center justify-between rounded-lg py-1.5 text-xs text-stone-500 transition hover:bg-amber-50/80 hover:text-stone-500"
                            >
                              <span>{isExpanded ? "收起詳情" : "展開詳情"}</span>
                              <span className="text-stone-500">{isExpanded ? "▲" : "▼"}</span>
                            </button>
                            {isExpanded && (
                              <div className="mt-2 space-y-1 rounded-lg bg-white/90 px-3 py-2 text-xs text-stone-500">
                                {payoutVisibleCols.includes("專案ID") && (
                                  <p><span className="text-stone-500">專案ID</span> {String(r.專案ID ?? "—")}</p>
                                )}
                                {payoutVisibleCols.includes("專案營收") && (
                                  <p><span className="text-stone-500">專案營收</span> {formatAmount(String(r.專案營收 ?? ""))}</p>
                                )}
                                {payoutVisibleCols.includes("專案總金額未稅") && (
                                  <p><span className="text-stone-500">專案總金額未稅</span> {formatAmount(String(r.專案總金額未稅 ?? ""))}</p>
                                )}
                                {payoutVisibleCols.includes("廠商預計付款日") && (
                                  <p><span className="text-stone-500">廠商預計付款日</span> {String(r.廠商預計付款日 ?? "—")}</p>
                                )}
                                {payoutVisibleCols.includes("廠商付款日期") && (
                                  <p><span className="text-stone-500">廠商付款日期</span> {String(r.廠商付款日期 ?? "—")}</p>
                                )}
                                {payoutVisibleCols.includes("分潤類型") && (
                                  <p>
                                    <span className="text-stone-500">分潤類型</span>{" "}
                                    {displayPayoutTypeWithRate(r.分潤類型, r.分潤成數) || "—"}
                                  </p>
                                )}
                                {payoutVisibleCols.includes("領取人") && (
                                  <p><span className="text-stone-500">領取人</span> {String(r.領取人 ?? "—")}</p>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
              {/* 大螢幕：表格 */}
              <div className="hidden overflow-x-auto rounded-xl border border-stone-200/90 md:block">
                <table className="min-w-full divide-y divide-stone-200">
                  <thead className="bg-stone-100">
                    <tr>
                      {showPayoutClaimChecks && (
                        <th className="px-3 py-3.5 text-left text-xs font-bold uppercase tracking-wider text-amber-800">
                          <label className="inline-flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={allPayoutClaimInViewSelected}
                              onChange={(e) => toggleAllPayoutClaimsInView(e.target.checked)}
                              className="h-4 w-4 rounded border-stone-300 text-amber-500 focus:ring-amber-400"
                            />
                            提領
                          </label>
                        </th>
                      )}
                      {payoutColsForActiveWorkflowTab.map((k) => (
                        <th
                          key={k}
                          className={
                            k === "分潤金額"
                              ? "px-4 py-3.5 text-left text-xs font-bold uppercase tracking-wider text-amber-800"
                              : k === "專案ID"
                                ? "px-4 py-3.5 text-left text-xs font-bold uppercase tracking-wider text-amber-800/80"
                                : "px-4 py-3.5 text-left text-xs font-bold uppercase tracking-wider text-stone-600"
                          }
                        >
                          {tableColumnLabels.payout?.[k] ?? k}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-200 bg-amber-50/40">
                    {searchedPayout.length === 0 ? (
                      <tr>
                        <td colSpan={(payoutColsForActiveWorkflowTab.length || 7) + (showPayoutClaimChecks ? 1 : 0)} className="px-4 py-8 text-center text-base font-medium text-stone-500">
                          {deferredPayoutSearch.trim()
                            ? "沒有符合搜尋結果"
                            : "此階段目前沒有分潤列，可切換上方「待結帳／待分潤／已分潤」或至財務填寫廠商／員工日期。"}
                        </td>
                      </tr>
                    ) : (
                      visiblePayoutRows.map((row, i) => {
                        const claimKind = showPayoutClaimChecks ? payoutRowClaimKind(row) : null;
                        const claimId = String(row.id ?? "");
                        const claimChecked =
                          claimKind === "claim"
                            ? selectedPayoutClaimIds.includes(claimId)
                            : claimKind === "withdraw"
                              ? selectedPayoutWithdrawIds.includes(claimId)
                              : false;
                        return (
                        <tr key={row.id ?? i} className={claimChecked ? "bg-amber-100/80" : "hover:bg-amber-50/80"}>
                          {showPayoutClaimChecks && (
                            <td className="px-3 py-3.5 align-middle">
                              {claimKind ? (
                                <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-stone-700">
                                  <input
                                    type="checkbox"
                                    checked={claimChecked}
                                    onChange={(e) => togglePayoutClaimId(claimKind, claimId, e.target.checked)}
                                    className="h-4 w-4 rounded border-stone-300 text-amber-500 focus:ring-amber-400"
                                  />
                                  <span className="whitespace-nowrap">{claimKind === "withdraw" ? `已申請 ${row.提領申請日 ?? ""}` : "可提領"}</span>
                                </label>
                              ) : (
                                <span className="text-xs text-stone-300">—</span>
                              )}
                            </td>
                          )}
                          {payoutColsForActiveWorkflowTab.map((k) => {
                            const r = row as unknown as Record<string, unknown>;
                            const val = r[k];
                            const str =
                              k === "分潤金額"
                                ? formatAmount(String(val ?? ""))
                                : k === "分潤類型"
                                  ? displayPayoutTypeWithRate(val, r.分潤成數) || "—"
                                  : String(val ?? "—");
                            if (k === "專案名稱") {
                              return (
                                <td key={k} className="min-w-[12rem] max-w-[22rem] px-4 py-3.5 text-sm">
                                  <ClickableProjectName
                                    name={String(val ?? "")}
                                    projectId={String(r.專案ID ?? "")}
                                    onOpen={openProjectDetailById}
                                  />
                                </td>
                              );
                            }
                            return (
                              <td
                                key={k}
                                className={`whitespace-nowrap px-4 py-3.5 text-sm ${
                                  k === "分潤金額" ? "font-bold tabular-nums text-amber-800" : k === "專案ID" ? "font-medium text-stone-500" : "font-medium text-stone-600"
                                }`}
                              >
                                {str}
                              </td>
                            );
                          })}
                        </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
              {searchedPayout.length > visiblePayoutRows.length && (
                <p className="mt-2 text-right text-xs text-stone-500">載入中 {visiblePayoutRows.length} / {searchedPayout.length}</p>
              )}
            </>
          )}
        </section>
        )}

        {/* 財務：依專案 + 發票清冊（發票 DB 可無專案ID） */}
        {activeSection === "finance" && (
        <>
        <section
          className={`rounded-2xl border border-stone-200/90 bg-white/90 p-4 shadow-xl ring-1 ring-amber-100/60 sm:p-6 ${
            financeSubTab === "invoices" && selectedInvoiceIds.length > 0 ? "mb-16 sm:mb-20" : ""
          }`}
        >
          <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <div>
              <h2 className="text-xl font-bold tracking-tight text-stone-900">財務</h2>
              <p className="mt-1 text-xs text-stone-500">
                員工分潤付款：內部員工匯款；KOL 匯款：匯給 KOL 老師；KOL 老師視角：唯讀預覽老師入口；發票清冊：客戶入帳；付款記錄：對外支出流水。
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap gap-1 rounded-xl border border-stone-200 bg-amber-50/90 p-1">
              <button
                type="button"
                onClick={() => setFinanceSubTab("employeePayout")}
                className={`rounded-lg px-3 py-2 text-xs font-semibold transition ${
                  financeSubTab === "employeePayout"
                    ? "bg-amber-500 text-slate-900 shadow shadow-amber-200/40"
                    : "text-stone-500 hover:text-stone-900"
                }`}
              >
                員工分潤付款
                {financeEmployeePayoutCounts.claimed > 0 ? (
                  <span className="ml-1 rounded-full bg-white/80 px-1.5 py-0.5 text-[10px] tabular-nums text-amber-950">
                    {financeEmployeePayoutCounts.claimed}
                  </span>
                ) : null}
              </button>
              <button
                type="button"
                onClick={() => setFinanceSubTab("kolRemittance")}
                className={`rounded-lg px-3 py-2 text-xs font-semibold transition ${
                  financeSubTab === "kolRemittance"
                    ? "bg-amber-500 text-slate-900 shadow shadow-amber-200/40"
                    : "text-stone-500 hover:text-stone-900"
                }`}
              >
                KOL 匯款
                {kolRemittanceCounts.pending > 0 ? (
                  <span className="ml-1 rounded-full bg-white/80 px-1.5 py-0.5 text-[10px] tabular-nums text-amber-950">
                    {kolRemittanceCounts.pending}
                  </span>
                ) : null}
              </button>
              {canPreviewKolPortalView ? (
                <button
                  type="button"
                  onClick={() => setFinanceSubTab("kolPortalView")}
                  className={`rounded-lg px-3 py-2 text-xs font-semibold transition ${
                    financeSubTab === "kolPortalView"
                      ? "bg-amber-500 text-slate-900 shadow shadow-amber-200/40"
                      : "text-stone-500 hover:text-stone-900"
                  }`}
                >
                  KOL 老師視角
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => setFinanceSubTab("byProject")}
                className={`rounded-lg px-3 py-2 text-xs font-semibold transition ${
                  financeSubTab === "byProject" ? "bg-amber-500 text-slate-900 shadow shadow-amber-200/40" : "text-stone-500 hover:text-stone-900"
                }`}
              >
                依專案
              </button>
              <button
                type="button"
                onClick={() => setFinanceSubTab("invoices")}
                className={`rounded-lg px-3 py-2 text-xs font-semibold transition ${
                  financeSubTab === "invoices" ? "bg-amber-500 text-slate-900 shadow shadow-amber-200/40" : "text-stone-500 hover:text-stone-900"
                }`}
              >
                發票清冊
              </button>
              {(me?.role === "董事長" || me?.role === "會計") ? (
                <button
                  type="button"
                  onClick={() => setFinanceSubTab("invoiceReview")}
                  className={`rounded-lg px-3 py-2 text-xs font-semibold transition ${
                    financeSubTab === "invoiceReview" ? "bg-amber-500 text-slate-900 shadow shadow-amber-200/40" : "text-stone-500 hover:text-stone-900"
                  }`}
                >
                  發票審核
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => setFinanceSubTab("payments")}
                className={`rounded-lg px-3 py-2 text-xs font-semibold transition ${
                  financeSubTab === "payments" ? "bg-amber-500 text-slate-900 shadow shadow-amber-200/40" : "text-stone-500 hover:text-stone-900"
                }`}
              >
                付款記錄
              </button>
              <button
                type="button"
                onClick={() => setFinanceSubTab("collectionSubmissions")}
                className={`rounded-lg px-3 py-2 text-xs font-semibold transition ${
                  financeSubTab === "collectionSubmissions"
                    ? "bg-amber-500 text-slate-900 shadow shadow-amber-200/40"
                    : "text-stone-500 hover:text-stone-900"
                }`}
              >
                收款申報
                {paymentSubmissions.length > 0 ? (
                  <span className="ml-1 rounded-full bg-white/80 px-1.5 py-0.5 text-[10px] tabular-nums">{paymentSubmissions.length}</span>
                ) : null}
              </button>
            </div>
          </div>

          {financeSubTab === "employeePayout" && (
            <>
              <div className="mb-4 grid gap-3 sm:grid-cols-3">
                <button
                  type="button"
                  onClick={() => setFinanceEmployeePayoutTab("pending")}
                  className={`rounded-xl border px-4 py-3 text-left ${
                    financeEmployeePayoutTab === "pending" ? "border-amber-400 bg-amber-50" : "border-amber-200/80 bg-amber-50/60"
                  }`}
                >
                  <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-amber-800">待付款</p>
                  <p className="mt-1 text-lg font-bold tabular-nums text-stone-900">
                    {financeEmployeePayoutCounts.pending}{" "}
                    <span className="text-sm font-semibold text-stone-500">筆</span>
                  </p>
                  <p className="mt-0.5 text-xs tabular-nums text-stone-600">
                    合計 {formatAmount(String(Math.round(financeEmployeePayoutCounts.pendingAmount)))}
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setFinanceEmployeePayoutTab("claimed")}
                  className={`rounded-xl border px-4 py-3 text-left ${
                    financeEmployeePayoutTab === "claimed" ? "border-orange-400 bg-orange-50" : "border-orange-200 bg-orange-50/70"
                  }`}
                >
                  <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-orange-800">已申請提領</p>
                  <p className="mt-1 text-lg font-bold tabular-nums text-stone-900">
                    {financeEmployeePayoutCounts.claimed}{" "}
                    <span className="text-sm font-semibold text-stone-500">筆</span>
                  </p>
                  <p className="mt-0.5 text-xs tabular-nums text-stone-600">
                    合計 {formatAmount(String(Math.round(financeEmployeePayoutCounts.claimedAmount)))}
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setFinanceEmployeePayoutTab("paid")}
                  className={`rounded-xl border px-4 py-3 text-left ${
                    financeEmployeePayoutTab === "paid" ? "border-emerald-400 bg-emerald-50" : "border-emerald-200/80 bg-emerald-50/50"
                  }`}
                >
                  <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-emerald-800">已付款</p>
                  <p className="mt-1 text-lg font-bold tabular-nums text-stone-900">
                    {financeEmployeePayoutCounts.paid}{" "}
                    <span className="text-sm font-semibold text-stone-500">筆</span>
                  </p>
                  <p className="mt-0.5 text-xs tabular-nums text-stone-600">
                    合計 {formatAmount(String(Math.round(financeEmployeePayoutCounts.paidAmount)))}
                  </p>
                </button>
              </div>
              <PaidDuplicateAlert lines={canSeeOutgoingDuplicateAlert ? paidDuplicatePeers.employee : []} />
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex rounded-lg border border-stone-200 bg-white/90 p-0.5">
                  <button
                    type="button"
                    onClick={() => setFinanceEmployeePayoutTab("pending")}
                    className={`rounded-md px-3 py-1 text-xs font-semibold transition ${
                      financeEmployeePayoutTab === "pending"
                        ? "bg-amber-500 text-slate-900"
                        : "text-stone-500 hover:text-stone-900"
                    }`}
                  >
                    待付款
                    <span className="ml-1 text-[10px] opacity-80">{financeEmployeePayoutCounts.pending}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setFinanceEmployeePayoutTab("claimed")}
                    className={`rounded-md px-3 py-1 text-xs font-semibold transition ${
                      financeEmployeePayoutTab === "claimed"
                        ? "bg-orange-500 text-white"
                        : "text-stone-500 hover:text-stone-900"
                    }`}
                  >
                    已申請
                    <span className="ml-1 text-[10px] opacity-80">{financeEmployeePayoutCounts.claimed}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setFinanceEmployeePayoutTab("paid")}
                    className={`rounded-md px-3 py-1 text-xs font-semibold transition ${
                      financeEmployeePayoutTab === "paid"
                        ? "bg-emerald-600 text-white"
                        : "text-stone-500 hover:text-stone-900"
                    }`}
                  >
                    已付款
                    <span className="ml-1 text-[10px] opacity-80">{financeEmployeePayoutCounts.paid}</span>
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={financeVendorResyncing}
                    onClick={() => void resyncFinanceVendorFromInvoices()}
                    className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 transition hover:border-amber-400 hover:bg-amber-50 disabled:opacity-60"
                  >
                    {financeVendorResyncing ? "同步中…" : "同步入帳至分潤"}
                  </button>
                  <input
                    type="text"
                    value={financeEmployeePayoutSearch}
                    onChange={(e) => setFinanceEmployeePayoutSearch(e.target.value)}
                    placeholder="搜尋專案、領取人、分潤類型…"
                    className="w-full min-w-0 max-w-60 rounded-full border border-stone-200 bg-stone-50 px-3.5 py-1.5 text-xs text-stone-800 placeholder:text-stone-500 focus:border-amber-500/60 focus:outline-none"
                  />
                </div>
              </div>
              {financeVendorResyncMessage && (
                <p className="mb-2 rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-900">{financeVendorResyncMessage}</p>
              )}
              {financePayoutEditError && (
                <p className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800">{financePayoutEditError}</p>
              )}
              <p className="mb-2 text-[11px] text-stone-500">
                {financeEmployeePayoutTab === "paid"
                  ? "已付款依匯款日分開。看某一天匯出多少，對當天的銀行紀錄。"
                  : "「已申請」是員工已經按下提領、還沒匯出的列。勾選後按下方「標記已付款」，僅董事長可操作。"}
              </p>
              <ListAmountSummary
                count={searchedFinanceEmployeePayout.length}
                amount={financeEmployeePayoutListTotal}
                label="分潤金額合計"
              />
              {financeEmployeePayoutTab === "paid" && financeEmployeePaidDayGroups.length > 0 ? (
                <div className="space-y-4">
                  {financeEmployeePaidDayGroups.map((group) => (
                    <section key={group.date} className="overflow-hidden rounded-xl border border-emerald-200">
                      <div className="flex items-center justify-between gap-4 bg-emerald-50 px-4 py-3">
                        <div>
                          <p className="text-[10px] font-bold tracking-wide text-emerald-800">匯款日</p>
                          <p className="text-xl font-bold tabular-nums text-stone-900">{group.date}</p>
                        </div>
                        <div className="text-right">
                          <p className="text-xs font-medium text-emerald-800">{group.rows.length} 筆</p>
                          <p className="text-2xl font-bold tabular-nums text-emerald-950">{formatAmount(String(Math.round(group.total)))}</p>
                        </div>
                      </div>
                      <div className="overflow-x-auto">
                        <table className="min-w-full divide-y divide-stone-200">
                          <thead className="bg-stone-100">
                            <tr>
                              <th className="px-3 py-3 text-left text-xs font-bold uppercase tracking-wider text-stone-600">已付款</th>
                              <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-stone-600">專案</th>
                              <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-stone-600">領取人</th>
                              <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-stone-600">分潤類型</th>
                              <th className="px-4 py-3 text-right text-xs font-bold uppercase tracking-wider text-stone-600">分潤金額</th>
                              <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-stone-600">廠商付款日</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-stone-200 bg-white">
                            {group.rows.map((row) => {
                              const id = String(row.id ?? "").trim();
                              const saving = id !== "" && financePayoutSavingIds.includes(id);
                              const pid = String(row.專案ID ?? "").trim();
                              const pname = String(row.專案名稱 ?? "").trim();
                              const canTogglePaid = me?.role === "董事長";
                              return (
                                <tr key={id || `${pid}-${row.領取人}-${row.分潤類型}`} className="hover:bg-emerald-50/40">
                                  <td className="px-3 py-3 align-middle">
                                    <label
                                      className={`inline-flex items-center gap-2 text-xs text-stone-700 ${
                                        canTogglePaid && id && !saving ? "cursor-pointer" : "cursor-not-allowed opacity-70"
                                      }`}
                                      title={canTogglePaid ? undefined : "僅董事長可勾選已付款"}
                                    >
                                      <input
                                        type="checkbox"
                                        checked
                                        disabled={saving || !id || !canTogglePaid}
                                        onChange={(e) => {
                                          if (!canTogglePaid) return;
                                          void persistEmployeePayoutPaid(row, e.target.checked);
                                        }}
                                        className="h-4 w-4 rounded border-stone-300 text-amber-500 focus:ring-amber-400 disabled:opacity-50"
                                      />
                                      {saving ? "儲存中…" : "已付"}
                                    </label>
                                  </td>
                                  <td className="px-4 py-3 text-sm">
                                    <div className="max-w-xs truncate font-semibold text-stone-900" title={pname || pid || undefined}>
                                      {pname || pid || "—"}
                                    </div>
                                    {pname && pid ? (
                                      <div className="max-w-xs truncate text-[11px] text-stone-400" title={pid}>
                                        {pid}
                                      </div>
                                    ) : null}
                                  </td>
                                  <td className="whitespace-nowrap px-4 py-3 text-sm font-medium text-stone-900">{row.領取人 ?? "—"}</td>
                                  <td className="whitespace-nowrap px-4 py-3 text-sm text-stone-600">{displayPayoutTypeWithRate(row.分潤類型, row.分潤成數) || "—"}</td>
                                  <td className="whitespace-nowrap px-4 py-3 text-right text-sm font-semibold tabular-nums text-stone-900">
                                    {formatAmount(row.分潤金額)}
                                  </td>
                                  <td className="whitespace-nowrap px-4 py-3 text-sm tabular-nums text-stone-600">{row.廠商付款日期 ?? "—"}</td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </section>
                  ))}
                </div>
              ) : (
              <div className="overflow-x-auto rounded-xl border border-stone-200/90">
                {searchedFinanceEmployeePayout.length === 0 ? (
                  <p className="px-4 py-10 text-center text-sm text-stone-500">
                    {financeEmployeePayoutTab === "claimed"
                      ? "目前沒有人提出提領。"
                      : financeEmployeePayoutTab === "pending"
                        ? `目前沒有待付員工分潤。發票若在「已入帳」仍為空，請按上方「同步入帳至分潤」。全公司分潤：待結帳 ${financeEmployeeWorkflowCounts.pending_vendor} 筆、待分潤 ${financeEmployeeWorkflowCounts.pending_payout} 筆。`
                        : "尚無已付款紀錄"}
                  </p>
                ) : (
                  <table className="min-w-full divide-y divide-stone-200">
                    <thead className="bg-stone-100">
                      <tr>
                        {me?.role === "董事長" && financeEmployeePayoutTab !== "paid" ? (
                          <th className="w-10 px-3 py-3 text-center">
                            <input
                              type="checkbox"
                              checked={
                                searchedFinanceEmployeePayout.some(
                                  (row) => String(row.id ?? "").trim() && !String(row.分潤匯款日期 ?? "").trim()
                                ) &&
                                searchedFinanceEmployeePayout
                                  .filter((row) => String(row.id ?? "").trim() && !String(row.分潤匯款日期 ?? "").trim())
                                  .every((row) => selectedFinancePayoutIds.includes(String(row.id ?? "").trim()))
                              }
                              onChange={() => {
                                const ids = searchedFinanceEmployeePayout
                                  .filter((row) => String(row.id ?? "").trim() && !String(row.分潤匯款日期 ?? "").trim())
                                  .map((row) => String(row.id ?? "").trim());
                                setSelectedFinancePayoutIds((prev) =>
                                  ids.length > 0 && ids.every((id) => prev.includes(id)) ? [] : ids
                                );
                              }}
                              className="h-4 w-4 rounded border-stone-300 text-amber-600 focus:ring-amber-500"
                              aria-label="全選待付款"
                            />
                          </th>
                        ) : (
                          <th className="px-3 py-3 text-left text-xs font-bold uppercase tracking-wider text-stone-600">已付款</th>
                        )}
                        <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-stone-600">
                          專案
                        </th>
                        <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-stone-600">
                          領取人
                        </th>
                        <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-stone-600">
                          分潤類型
                        </th>
                        <th className="px-4 py-3 text-right text-xs font-bold uppercase tracking-wider text-stone-600">
                          分潤金額
                        </th>
                        <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-stone-600">
                          廠商付款日
                        </th>
                        <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-stone-600">
                          提領
                        </th>
                        <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-stone-600">
                          分潤匯款日
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-200 bg-white">
                      {searchedFinanceEmployeePayout.map((row) => {
                        const id = String(row.id ?? "").trim();
                        const saving = id !== "" && financePayoutSavingIds.includes(id);
                        const isPaid = String(row.分潤匯款日期 ?? "").trim() !== "";
                        const pid = String(row.專案ID ?? "").trim();
                        const pname = String(row.專案名稱 ?? "").trim();
                        const canTogglePaid = me?.role === "董事長";
                        return (
                          <tr key={id || `${pid}-${row.領取人}-${row.分潤類型}`} className="hover:bg-amber-50/40">
                            {canTogglePaid && financeEmployeePayoutTab !== "paid" ? (
                              <td className="px-3 py-3 text-center">
                                <input
                                  type="checkbox"
                                  checked={id !== "" && selectedFinancePayoutIds.includes(id)}
                                  disabled={saving || !id || isPaid}
                                  onChange={() =>
                                    setSelectedFinancePayoutIds((prev) =>
                                      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
                                    )
                                  }
                                  className="h-4 w-4 rounded border-stone-300 text-amber-600 focus:ring-amber-500 disabled:opacity-50"
                                  aria-label={`選取 ${pname || row.領取人 || id}`}
                                />
                              </td>
                            ) : (
                              <td className="px-3 py-3 align-middle">
                                <label
                                  className={`inline-flex items-center gap-2 text-xs text-stone-700 ${
                                    canTogglePaid && id && !saving ? "cursor-pointer" : "cursor-not-allowed opacity-70"
                                  }`}
                                  title={canTogglePaid ? undefined : "僅董事長可勾選已付款"}
                                >
                                  <input
                                    type="checkbox"
                                    checked={isPaid}
                                    disabled={saving || !id || !canTogglePaid}
                                    onChange={(e) => {
                                      if (!canTogglePaid) return;
                                      void persistEmployeePayoutPaid(row, e.target.checked);
                                    }}
                                    className="h-4 w-4 rounded border-stone-300 text-amber-500 focus:ring-amber-400 disabled:opacity-50"
                                  />
                                  {saving ? "儲存中…" : isPaid ? "已付" : "待付"}
                                </label>
                              </td>
                            )}
                            <td className="px-4 py-3 text-sm">
                              <div
                                className="max-w-xs truncate font-semibold text-stone-900"
                                title={pname || pid || undefined}
                              >
                                {pname || pid || "—"}
                              </div>
                              {pname && pid ? (
                                <div className="max-w-xs truncate text-[11px] text-stone-400" title={pid}>
                                  {pid}
                                </div>
                              ) : null}
                            </td>
                            <td className="whitespace-nowrap px-4 py-3 text-sm font-medium text-stone-900">
                              {row.領取人 ?? "—"}
                            </td>
                            <td className="whitespace-nowrap px-4 py-3 text-sm text-stone-600">
                              {displayPayoutTypeWithRate(row.分潤類型, row.分潤成數) || "—"}
                            </td>
                            <td className="whitespace-nowrap px-4 py-3 text-right text-sm font-semibold tabular-nums text-stone-900">
                              {formatAmount(row.分潤金額)}
                            </td>
                            <td className="whitespace-nowrap px-4 py-3 text-sm tabular-nums text-stone-600">
                              {row.廠商付款日期 ?? "—"}
                            </td>
                            <td className={`whitespace-nowrap px-4 py-3 text-sm ${String(row.提領申請日 ?? "").trim() ? "font-semibold text-orange-800" : "text-stone-400"}`}>
                              {String(row.提領申請日 ?? "").trim() ? `已申請 ${row.提領申請日}` : "尚未申請"}
                            </td>
                            <td className="whitespace-nowrap px-4 py-3 text-sm tabular-nums text-stone-600">
                              {row.分潤匯款日期 ?? "—"}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
              )}
              {me?.role === "董事長" && financeEmployeePayoutTab !== "paid" && selectedFinancePayoutIds.length > 0 ? (
                <div className="sticky bottom-4 z-40 mt-4">
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-white/95 px-4 py-3 shadow-xl ring-1 ring-emerald-100 backdrop-blur">
                    <div className="text-sm">
                      <span className="font-bold text-emerald-800">已選 {selectedFinancePayoutIds.length} 筆</span>
                      <span className="ml-2 tabular-nums text-stone-600">
                        合計 NT${" "}
                        {searchedFinanceEmployeePayout
                          .filter((row) => selectedFinancePayoutIds.includes(String(row.id ?? "").trim()))
                          .reduce((sum, row) => sum + parseNumericField(row.分潤金額), 0)
                          .toLocaleString("zh-TW")}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={financePayoutSavingIds.length > 0}
                      onClick={() => void markVisibleEmployeePayoutsPaid()}
                      className="rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-bold text-white shadow transition hover:bg-emerald-500 disabled:opacity-60"
                    >
                      {financePayoutSavingIds.length > 0 ? "標記中…" : "標記已付款"}
                    </button>
                  </div>
                </div>
              ) : null}
            </>
          )}

          {financeSubTab === "kolRemittance" && (
            <>
              <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded-xl border border-amber-200/80 bg-amber-50/60 px-4 py-3">
                  <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-amber-800">待匯款</p>
                  <p className="mt-1 text-lg font-bold tabular-nums text-stone-900">
                    {kolRemittanceCounts.pending}{" "}
                    <span className="text-sm font-semibold text-stone-500">筆</span>
                  </p>
                  <p className="mt-0.5 text-xs tabular-nums text-stone-600">
                    KOL 費用合計 {formatAmount(String(Math.round(kolRemittanceCounts.pendingAmount)))}
                  </p>
                  <p className="mt-0.5 text-xs tabular-nums text-stone-600">
                    含稅合計 {formatAmount(String(Math.round(kolRemittanceCounts.pendingTaxIncludedAmount)))}
                  </p>
                </div>
                <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/50 px-4 py-3">
                  <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-emerald-800">已匯款</p>
                  <p className="mt-1 text-lg font-bold tabular-nums text-stone-900">
                    {kolRemittanceCounts.remitted}{" "}
                    <span className="text-sm font-semibold text-stone-500">筆</span>
                  </p>
                  <p className="mt-0.5 text-xs tabular-nums text-stone-600">
                    合計 {formatAmount(String(Math.round(kolRemittanceCounts.remittedAmount)))}
                  </p>
                </div>
              </div>
              <PaidDuplicateAlert lines={canSeeOutgoingDuplicateAlert ? paidDuplicatePeers.kol : []} />
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex rounded-lg border border-stone-200 bg-white/90 p-0.5">
                  <button
                    type="button"
                    onClick={() => setFinanceKolRemittanceTab("pending")}
                    className={`rounded-md px-3 py-1 text-xs font-semibold transition ${
                      financeKolRemittanceTab === "pending"
                        ? "bg-amber-500 text-slate-900"
                        : "text-stone-500 hover:text-stone-900"
                    }`}
                  >
                    待匯款 ({kolRemittanceCounts.pending})
                  </button>
                  <button
                    type="button"
                    onClick={() => setFinanceKolRemittanceTab("remitted")}
                    className={`rounded-md px-3 py-1 text-xs font-semibold transition ${
                      financeKolRemittanceTab === "remitted"
                        ? "bg-emerald-600 text-white"
                        : "text-stone-500 hover:text-stone-900"
                    }`}
                  >
                    已匯款 ({kolRemittanceCounts.remitted})
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={kolRemittanceLoading || kolLaborDownloadRows.length === 0}
                    onClick={openNeverDownloadedKolLaborReceipts}
                    className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-950 transition hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50"
                    title={
                      neverDownloadedKolLaborRows.length > 0
                        ? "下載目前分頁裡從未下載過的勞報，全部放進同一份 PDF"
                        : "再下載剛剛那一批勞報，不含更早下載過的列"
                    }
                  >
                    {neverDownloadedKolLaborRows.length > 0 ? "下載未下載勞報" : "再下載剛剛那批勞報"}
                    {kolLaborDownloadRows.length > 0 ? `（${kolLaborDownloadRows.length}）` : ""}
                  </button>
                  <input
                    type="text"
                    value={kolRemittanceSearch}
                    onChange={(e) => setKolRemittanceSearch(e.target.value)}
                    placeholder="搜尋專案、KOL、發票號碼…"
                    className="w-full min-w-0 max-w-60 rounded-full border border-stone-200 bg-stone-50 px-3.5 py-1.5 text-xs text-stone-800 placeholder:text-stone-500 focus:border-amber-500/60 focus:outline-none"
                  />
                </div>
              </div>
              {kolRemittanceError && (
                <p className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800">{kolRemittanceError}</p>
              )}
              <p className="mb-2 text-[11px] text-stone-500">
                KOL 填寫請款憑證後會出現在「待匯款」。勾選多筆可看合計並批次登記匯款；若為勞務報酬也可「批次下載勞報」。「下載未下載勞報」會把目前分頁裡從未下載過的勞報排進同一份 PDF。若剛剛那批已被注記，按鈕會改成「再下載剛剛那批勞報」，只重抓同一輪下載的列。下載過的列會注記「已下載」。匯款日期空白時，登記當下帶入今日。登記會寫入付款記錄（類型 KOL）。誤點登記可在「已匯款」按「撤回匯款」。
                {canPreviewKolPortalView ? " 可按「老師視角」以唯讀方式查看該 KOL 入口。" : ""}
              </p>
              {canRegisterKolAdvanceRemit ? (
                <div className="mb-4 rounded-xl border border-rose-200/80 bg-rose-50/40 p-4">
                  <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-rose-900">代填憑證並登記已匯款</h3>
                      <p className="mt-0.5 text-[11px] leading-relaxed text-stone-600">
                        適用「未入帳代墊」或「可請款／待提領」：代填發票後直接登記已匯款，老師端不會再出現待提領。未入帳不會假填廠商付款日。
                      </p>
                    </div>
                    <span className="rounded-full border border-rose-200 bg-white px-2.5 py-0.5 text-[10px] font-bold text-rose-800">
                      候選 {kolAdvanceCandidates.length}
                    </span>
                  </div>
                  <div className="mb-3">
                    <input
                      type="search"
                      value={kolAdvanceSearch}
                      onChange={(e) => setKolAdvanceSearch(e.target.value)}
                      placeholder="搜尋專案、KOL（未入帳／可請款）…"
                      className="w-full max-w-md rounded-full border border-rose-200 bg-white px-3.5 py-1.5 text-xs text-stone-800 placeholder:text-stone-400 focus:border-rose-400 focus:outline-none"
                    />
                  </div>
                  {kolAdvanceCandidatesLoading ? (
                    <p className="text-xs text-stone-500">載入候選中…</p>
                  ) : searchedKolAdvanceCandidates.length === 0 ? (
                    <p className="text-xs text-stone-500">目前沒有可代填的未入帳／可請款專案。</p>
                  ) : (
                    <div className="grid gap-3 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
                      <div className="max-h-48 overflow-auto rounded-lg border border-rose-200/70 bg-white">
                        <ul className="divide-y divide-rose-100 text-sm">
                          {searchedKolAdvanceCandidates.slice(0, 80).map((row) => {
                            const selected = kolAdvanceSelectedPid === row.專案ID;
                            const isAdvanceUnpaid = row.結帳狀態 === "未入帳";
                            return (
                              <li key={row.專案ID}>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setKolAdvanceSelectedPid(row.專案ID);
                                    setKolAdvanceForm({
                                      匯款日期: new Date().toISOString().slice(0, 10),
                                      匯款金額: row.預設匯款金額 || row.KOL費用未稅 || "",
                                      付款對象: row.KOL名稱 || "",
                                      備註: isAdvanceUnpaid
                                        ? "代墊：廠商尚未入帳"
                                        : "內部代填憑證並登記匯款（跳過待提領）",
                                      KOL發票號碼: "",
                                      KOL發票日期: "",
                                      KOL發票金額: row.預設匯款金額 || row.KOL費用未稅 || "",
                                    });
                                    void (async () => {
                                      try {
                                        const res = await fetch(
                                          `/api/kol-invoices?專案ID=${encodeURIComponent(row.專案ID)}`,
                                          { cache: "no-store" }
                                        );
                                        const data = (await safeResJson(res)) as {
                                          ok?: boolean;
                                          invoice?: {
                                            KOL發票號碼?: string | null;
                                            KOL發票日期?: string | null;
                                            KOL發票金額?: string | null;
                                          } | null;
                                        };
                                        if (!res.ok || !data.ok || !data.invoice) return;
                                        const inv = data.invoice;
                                        setKolAdvanceForm((f) => ({
                                          ...f,
                                          KOL發票號碼: String(inv.KOL發票號碼 ?? "").trim() || f.KOL發票號碼,
                                          KOL發票日期:
                                            String(inv.KOL發票日期 ?? "").trim().slice(0, 10) || f.KOL發票日期,
                                          KOL發票金額:
                                            String(inv.KOL發票金額 ?? "").trim() || f.KOL發票金額,
                                        }));
                                      } catch {
                                        /* ignore preload */
                                      }
                                    })();
                                  }}
                                  className={`block w-full px-3 py-2 text-left transition ${
                                    selected ? "bg-rose-100/80" : "hover:bg-rose-50/80"
                                  }`}
                                >
                                  <span className="flex items-center gap-1.5">
                                    <span className="min-w-0 flex-1 truncate font-semibold text-stone-900">
                                      {row.專案名稱}
                                    </span>
                                    <span
                                      className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                        isAdvanceUnpaid
                                          ? "bg-stone-200 text-stone-700"
                                          : "bg-sky-100 text-sky-900"
                                      }`}
                                    >
                                      {isAdvanceUnpaid ? "未入帳／代墊" : "可請款／待提領"}
                                    </span>
                                  </span>
                                  <span className="mt-0.5 block truncate text-[11px] text-stone-500">
                                    {row.KOL名稱} · {row.專案ID} · 費用 {formatAmount(row.KOL費用未稅)}
                                    {` · 含稅 ${formatAmount(String(kolUntaxedToTaxIncludedAmount(row.KOL費用未稅)))}`}
                                  </span>
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                      <div className="rounded-lg border border-rose-200/70 bg-white p-3">
                        {kolAdvanceSelectedPid ? (
                          <div className="space-y-2">
                            <p className="text-[11px] font-bold text-rose-900">① 代填請款憑證（發票）</p>
                            <label className="block text-[11px] font-semibold text-stone-600">
                              發票號碼 *
                              <input
                                type="text"
                                value={kolAdvanceForm.KOL發票號碼}
                                disabled={kolAdvanceSaving}
                                onChange={(e) =>
                                  setKolAdvanceForm((f) => ({ ...f, KOL發票號碼: e.target.value }))
                                }
                                placeholder="老師開立的發票號碼"
                                className="mt-1 w-full rounded border border-stone-200 px-2 py-1.5 text-sm disabled:opacity-60"
                              />
                            </label>
                            <div className="grid grid-cols-2 gap-2">
                              <label className="block text-[11px] font-semibold text-stone-600">
                                發票日期
                                <input
                                  type="date"
                                  value={kolAdvanceForm.KOL發票日期}
                                  disabled={kolAdvanceSaving}
                                  onChange={(e) =>
                                    setKolAdvanceForm((f) => ({ ...f, KOL發票日期: e.target.value }))
                                  }
                                  className="mt-1 w-full rounded border border-stone-200 px-2 py-1.5 text-sm disabled:opacity-60"
                                />
                              </label>
                              <label className="block text-[11px] font-semibold text-stone-600">
                                發票金額
                                <input
                                  type="text"
                                  value={kolAdvanceForm.KOL發票金額}
                                  disabled={kolAdvanceSaving}
                                  onChange={(e) =>
                                    setKolAdvanceForm((f) => ({ ...f, KOL發票金額: e.target.value }))
                                  }
                                  className="mt-1 w-full rounded border border-stone-200 px-2 py-1.5 text-right text-sm tabular-nums disabled:opacity-60"
                                />
                              </label>
                            </div>
                            <p className="pt-1 text-[11px] font-bold text-rose-900">② 登記匯款（直接已匯款）</p>
                            <label className="block text-[11px] font-semibold text-stone-600">
                              匯款日期
                              <input
                                type="date"
                                value={kolAdvanceForm.匯款日期}
                                disabled={kolAdvanceSaving}
                                onChange={(e) =>
                                  setKolAdvanceForm((f) => ({ ...f, 匯款日期: e.target.value }))
                                }
                                className="mt-1 w-full rounded border border-stone-200 px-2 py-1.5 text-sm disabled:opacity-60"
                              />
                            </label>
                            <label className="block text-[11px] font-semibold text-stone-600">
                              匯款金額
                              <input
                                type="text"
                                value={kolAdvanceForm.匯款金額}
                                disabled={kolAdvanceSaving}
                                onChange={(e) =>
                                  setKolAdvanceForm((f) => ({ ...f, 匯款金額: e.target.value }))
                                }
                                className="mt-1 w-full rounded border border-stone-200 px-2 py-1.5 text-right text-sm tabular-nums disabled:opacity-60"
                              />
                            </label>
                            <label className="block text-[11px] font-semibold text-stone-600">
                              付款對象
                              <input
                                type="text"
                                value={kolAdvanceForm.付款對象}
                                disabled={kolAdvanceSaving}
                                onChange={(e) =>
                                  setKolAdvanceForm((f) => ({ ...f, 付款對象: e.target.value }))
                                }
                                className="mt-1 w-full rounded border border-stone-200 px-2 py-1.5 text-sm disabled:opacity-60"
                              />
                            </label>
                            <label className="block text-[11px] font-semibold text-stone-600">
                              備註
                              <input
                                type="text"
                                value={kolAdvanceForm.備註}
                                disabled={kolAdvanceSaving}
                                onChange={(e) =>
                                  setKolAdvanceForm((f) => ({ ...f, 備註: e.target.value }))
                                }
                                className="mt-1 w-full rounded border border-stone-200 px-2 py-1.5 text-sm disabled:opacity-60"
                              />
                            </label>
                            <button
                              type="button"
                              disabled={kolAdvanceSaving}
                              onClick={() => void registerKolAdvanceRemittance()}
                              className="mt-1 w-full rounded-lg bg-rose-700 px-3 py-2 text-sm font-bold text-white hover:bg-rose-600 disabled:opacity-60"
                            >
                              {kolAdvanceSaving ? "登記中…" : "代填憑證並確認已匯款"}
                            </button>
                          </div>
                        ) : (
                          <p className="py-6 text-center text-xs text-stone-500">請從左側選取專案</p>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              ) : null}
              <div className="overflow-x-auto rounded-xl border border-stone-200/90">
                {kolRemittanceLoading ? (
                  <p className="px-4 py-8 text-center text-stone-500">載入中…</p>
                ) : searchedKolRemittanceItems.length === 0 ? (
                  <p className="px-4 py-8 text-center text-stone-500">
                    {financeKolRemittanceTab === "pending"
                      ? "目前沒有待匯款專案（需 KOL 已提交請款憑證）。"
                      : "尚無已匯款紀錄。"}
                  </p>
                ) : (
                  <table className="min-w-full divide-y divide-stone-200">
                    <thead className="bg-stone-100">
                      <tr>
                        {financeKolRemittanceTab === "pending" ? (
                          <th className="w-10 px-3 py-3 text-center">
                            <input
                              type="checkbox"
                              checked={
                                searchedKolRemittanceItems.length > 0 &&
                                searchedKolRemittanceItems.every((r) =>
                                  selectedKolRemitPids.includes(r.專案ID)
                                )
                              }
                              onChange={() => {
                                const ids = searchedKolRemittanceItems.map((r) => r.專案ID);
                                setSelectedKolRemitPids((prev) =>
                                  ids.length > 0 && ids.every((id) => prev.includes(id)) ? [] : ids
                                );
                              }}
                              className="h-4 w-4 rounded border-stone-300 text-amber-600 focus:ring-amber-500"
                              aria-label="全選待匯款專案"
                            />
                          </th>
                        ) : null}
                        <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-stone-600">專案</th>
                        <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-stone-600">KOL</th>
                        <th className="px-4 py-3 text-right text-xs font-bold uppercase tracking-wider text-stone-600">KOL費用未稅</th>
                        <th className="px-4 py-3 text-right text-xs font-bold uppercase tracking-wider text-stone-600">車馬費</th>
                        <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-stone-600">請款方式</th>
                        <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-stone-600">請款憑證</th>
                        <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-stone-600">客戶入帳日</th>
                        {financeKolRemittanceTab === "pending" ? (
                          <>
                            <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-stone-600">匯款日期</th>
                            <th className="px-4 py-3 text-right text-xs font-bold uppercase tracking-wider text-stone-600">匯款金額</th>
                            <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-stone-600">付款對象</th>
                            <th className="px-4 py-3 text-center text-xs font-bold uppercase tracking-wider text-stone-600">操作</th>
                          </>
                        ) : (
                          <>
                            <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-stone-600">匯款日期</th>
                            <th className="px-4 py-3 text-right text-xs font-bold uppercase tracking-wider text-stone-600">匯款金額</th>
                            <th className="px-4 py-3 text-center text-xs font-bold uppercase tracking-wider text-stone-600">操作</th>
                          </>
                        )}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-200 bg-white">
                      {searchedKolRemittanceItems.map((row) => {
                        const pid = row.專案ID;
                        const saving = kolRemittanceSavingPid === pid || kolRemitBatchSaving;
                        const draft = kolRemitDrafts[pid] ?? {
                          匯款日期: "",
                          匯款金額: row.KOL費用未稅 || "",
                          付款對象: row.KOL名稱 || "",
                          備註: "",
                        };
                        return (
                          <tr key={pid} className="hover:bg-amber-50/40">
                            {financeKolRemittanceTab === "pending" ? (
                              <td className="px-3 py-3 text-center">
                                <input
                                  type="checkbox"
                                  checked={selectedKolRemitPids.includes(pid)}
                                  onChange={() =>
                                    setSelectedKolRemitPids((prev) =>
                                      prev.includes(pid) ? prev.filter((x) => x !== pid) : [...prev, pid]
                                    )
                                  }
                                  className="h-4 w-4 rounded border-stone-300 text-amber-600 focus:ring-amber-500"
                                  aria-label={`選取 ${row.專案名稱}`}
                                />
                              </td>
                            ) : null}
                            <td className="px-4 py-3 text-sm">
                              <div className="max-w-xs truncate font-semibold text-stone-900" title={row.專案名稱}>
                                {row.專案名稱 || pid}
                              </div>
                              <div className="max-w-xs truncate text-[11px] text-stone-400" title={pid}>
                                {pid}
                              </div>
                              {row.代墊 ? (
                                <span
                                  className="mt-1 inline-block rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-rose-800"
                                  title="公司代墊匯出：廠商付款日期尚未填寫"
                                >
                                  代墊
                                </span>
                              ) : null}
                            </td>
                            <td className="whitespace-nowrap px-4 py-3 text-sm font-medium text-stone-900">
                              <div>{row.KOL名稱}</div>
                              {canPreviewKolPortalView ? (
                                <button
                                  type="button"
                                  onClick={() => openKolPortalPreview(row.PartnerID)}
                                  className="mt-0.5 text-[11px] font-semibold text-sky-800 underline-offset-2 hover:underline"
                                  title="以唯讀開啟該 KOL 老師入口"
                                >
                                  老師視角
                                </button>
                              ) : null}
                            </td>
                            <td className="whitespace-nowrap px-4 py-3 text-right text-sm font-semibold tabular-nums text-stone-900">
                              <div>{formatAmount(row.KOL費用未稅)}</div>
                              {row.請款方式 === "勞務報酬" ? null : (
                                <div className="text-[11px] font-medium text-stone-500">
                                  含稅 {formatAmount(String(kolUntaxedToTaxIncludedAmount(row.KOL費用未稅)))}
                                </div>
                              )}
                            </td>
                            <td className="whitespace-nowrap px-4 py-3 text-right text-sm tabular-nums text-stone-600" title="不開發票，不含在匯款金額">
                              {formatAmount(row.KOL應收額外成本)}
                            </td>
                            <td className="whitespace-nowrap px-4 py-3 text-sm text-stone-700">
                              {row.請款方式 === "勞務報酬" ? "勞務報酬" : "發票"}
                            </td>
                            <td className="px-4 py-3 text-sm">
                              <div className="font-medium text-stone-800">{row.請款憑證摘要 || "—"}</div>
                              {row.請款方式 === "勞務報酬" && row.勞務期間起 ? (
                                <div className="text-[11px] text-stone-500">
                                  {row.勞務期間起} ~ {row.勞務期間迄} · 應領 {row.給付總額 || row.KOL費用未稅}
                                  {row.實領金額 ? ` · 實領 ${row.實領金額}` : ""}
                                </div>
                              ) : row.KOL發票日期 ? (
                                <div className="text-[11px] text-stone-500">{row.KOL發票日期}</div>
                              ) : null}
                              {row.請款方式 === "勞務報酬" && row.勞報下載時間 ? (
                                <span
                                  className="mt-1 inline-flex rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-emerald-900"
                                  title={`最後下載：${formatTaipeiDateTime(row.勞報下載時間)}`}
                                >
                                  已下載 {formatTaipeiDateTime(row.勞報下載時間).slice(0, 16)}
                                </span>
                              ) : null}
                            </td>
                            <td className="whitespace-nowrap px-4 py-3 text-sm tabular-nums text-stone-600">
                              {row.廠商付款日期 || "—"}
                            </td>
                            {financeKolRemittanceTab === "pending" ? (
                              <>
                                <td className="whitespace-nowrap px-2 py-2">
                                  <input
                                    type="date"
                                    value={draft.匯款日期}
                                    disabled={saving}
                                    onChange={(e) =>
                                      setKolRemitDrafts((prev) => ({
                                        ...prev,
                                        [pid]: { ...draft, 匯款日期: e.target.value },
                                      }))
                                    }
                                    className="w-full min-w-[8.5rem] rounded border border-stone-200 bg-white px-2 py-1 text-xs disabled:opacity-60"
                                    title="空白則登記時帶入當日"
                                  />
                                </td>
                                <td className="whitespace-nowrap px-2 py-2">
                                  <input
                                    type="text"
                                    value={draft.匯款金額}
                                    disabled={saving}
                                    onChange={(e) =>
                                      setKolRemitDrafts((prev) => ({
                                        ...prev,
                                        [pid]: { ...draft, 匯款金額: e.target.value },
                                      }))
                                    }
                                    className="w-full min-w-[5rem] rounded border border-stone-200 bg-white px-2 py-1 text-right text-xs tabular-nums disabled:opacity-60"
                                  />
                                </td>
                                <td className="whitespace-nowrap px-2 py-2">
                                  <input
                                    type="text"
                                    value={draft.付款對象}
                                    disabled={saving}
                                    onChange={(e) =>
                                      setKolRemitDrafts((prev) => ({
                                        ...prev,
                                        [pid]: { ...draft, 付款對象: e.target.value },
                                      }))
                                    }
                                    className="w-full min-w-[7rem] rounded border border-stone-200 bg-white px-2 py-1 text-xs disabled:opacity-60"
                                  />
                                </td>
                                <td className="whitespace-nowrap px-3 py-2 text-center align-middle">
                                  <div className="flex flex-col items-center gap-1.5">
                                    <button
                                      type="button"
                                      disabled={saving}
                                      onClick={() => void registerKolRemittance(row)}
                                      className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-60"
                                    >
                                      {saving && kolRemittanceSavingPid === pid ? "登記中…" : "登記匯款"}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={saving}
                                      onClick={() => void revokeKolClaimFromFinance(row)}
                                      className="text-[11px] font-semibold text-rose-700 underline-offset-2 hover:underline disabled:opacity-60"
                                    >
                                      撤回請款
                                    </button>
                                    {row.請款方式 === "勞務報酬" ? (
                                      <button
                                        type="button"
                                        onClick={() => openKolLaborReceipt(pid)}
                                        className={`text-[11px] font-semibold underline-offset-2 hover:underline ${
                                          row.勞報下載時間
                                            ? "text-emerald-800"
                                            : "text-amber-800"
                                        }`}
                                      >
                                        {row.勞報下載時間 ? "再下載勞報" : "下載勞報"}
                                      </button>
                                    ) : null}
                                    {canPreviewKolPortalView ? (
                                      <button
                                        type="button"
                                        onClick={() => openKolPortalPreview(row.PartnerID)}
                                        className="text-[11px] font-semibold text-sky-800 underline-offset-2 hover:underline"
                                      >
                                        老師視角
                                      </button>
                                    ) : null}
                                  </div>
                                </td>
                              </>
                            ) : (
                              <>
                                <td className="whitespace-nowrap px-4 py-3 text-sm tabular-nums font-semibold text-emerald-800">
                                  {row.KOL匯款日期 || "—"}
                                </td>
                                <td className="whitespace-nowrap px-4 py-3 text-right text-sm font-semibold tabular-nums text-stone-900">
                                  <div>{formatAmount(row.KOL匯款金額 || row.KOL費用未稅)}</div>
                                  {row.請款方式 === "勞務報酬" ? null : (
                                    <div className="text-[11px] font-medium text-stone-500">
                                      含稅 {formatAmount(String(kolUntaxedToTaxIncludedAmount(row.KOL費用未稅)))}
                                    </div>
                                  )}
                                </td>
                                <td className="whitespace-nowrap px-3 py-2 text-center">
                                  <div className="flex flex-col items-center gap-1">
                                    <button
                                      type="button"
                                      disabled={saving}
                                      onClick={() => void revokeKolRemittanceRegistration(row)}
                                      className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-60"
                                      title="誤點登記匯款時可撤回；憑證保留，回到待匯款"
                                    >
                                      {saving && kolRemittanceSavingPid === pid ? "撤回中…" : "撤回匯款"}
                                    </button>
                                    {row.請款方式 === "勞務報酬" ? (
                                      <button
                                        type="button"
                                        onClick={() => openKolLaborReceipt(pid)}
                                        className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold ${
                                          row.勞報下載時間
                                            ? "border-emerald-200 bg-emerald-50 text-emerald-950 hover:bg-emerald-100"
                                            : "border-amber-200 bg-amber-50 text-amber-950 hover:bg-amber-100"
                                        }`}
                                      >
                                        {row.勞報下載時間 ? "再下載勞報" : "下載勞報"}
                                      </button>
                                    ) : null}
                                    {canPreviewKolPortalView ? (
                                      <button
                                        type="button"
                                        onClick={() => openKolPortalPreview(row.PartnerID)}
                                        className="rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1 text-[11px] font-semibold text-sky-900 hover:bg-sky-100"
                                      >
                                        老師視角
                                      </button>
                                    ) : null}
                                  </div>
                                </td>
                              </>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>

              {financeKolRemittanceTab === "pending" && selectedKolRemitPids.length > 0 ? (
                <div className="sticky bottom-4 z-40 mt-4">
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-white/95 px-4 py-3 shadow-xl ring-1 ring-emerald-100 backdrop-blur">
                    <div className="text-sm">
                      <span className="font-bold text-emerald-800">已選 {selectedKolRemitPids.length} 筆</span>
                      <span className="ml-2 tabular-nums text-stone-600">
                        合計 NT$ {selectedKolRemitTotal.toLocaleString("zh-TW")}
                      </span>
                      <span className="ml-2 tabular-nums text-stone-600">
                        含稅 NT$ {selectedKolRemitTaxIncludedTotal.toLocaleString("zh-TW")}
                      </span>
                      {selectedKolRemitLaborRows.length > 0 ? (
                        <span className="ml-2 text-xs text-amber-800">
                          勞報 {selectedKolRemitLaborRows.length} 筆
                        </span>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {selectedKolRemitLaborRows.length > 0 ? (
                        <button
                          type="button"
                          onClick={() =>
                            openKolLaborReceiptBatch(selectedKolRemitLaborRows.map((r) => r.專案ID))
                          }
                          className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm font-bold text-amber-950 shadow-sm transition hover:bg-amber-100"
                        >
                          批次下載勞報
                          {selectedKolRemitLaborRows.length > 1
                            ? `（${selectedKolRemitLaborRows.length}）`
                            : ""}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        disabled={kolRemitBatchSaving}
                        onClick={openKolRemitBatch}
                        className="rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-bold text-white shadow transition hover:bg-emerald-500 disabled:opacity-60"
                      >
                        登記匯款
                      </button>
                    </div>
                  </div>
                </div>
              ) : null}

              {kolRemitBatchOpen ? (
                <div className="fixed inset-0 z-[80] flex items-end justify-center bg-stone-900/50 p-0 backdrop-blur-sm sm:items-center sm:p-4">
                  <div
                    className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl border border-stone-200 bg-white shadow-2xl sm:rounded-2xl"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="kol-remit-batch-title"
                  >
                    <header className="flex items-center justify-between border-b border-stone-200 px-5 py-4">
                      <div>
                        <h3 id="kol-remit-batch-title" className="text-lg font-bold text-stone-900">
                          批次登記匯款
                        </h3>
                        <p className="mt-0.5 text-xs text-stone-500">
                          {selectedKolRemitPids.length} 筆 · 合計 NT$ {selectedKolRemitTotal.toLocaleString("zh-TW")}
                          {" · "}
                          含稅 NT$ {selectedKolRemitTaxIncludedTotal.toLocaleString("zh-TW")}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={kolRemitBatchSaving}
                        onClick={() => setKolRemitBatchOpen(false)}
                        className="rounded-xl border border-stone-300 px-3 py-1.5 text-sm font-semibold text-stone-600 hover:bg-stone-50 disabled:opacity-50"
                      >
                        關閉
                      </button>
                    </header>
                    <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-stone-500">匯款日期</label>
                        <input
                          type="date"
                          value={kolRemitBatchDate}
                          onChange={(e) => setKolRemitBatchDate(e.target.value)}
                          className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm focus:border-emerald-400 focus:outline-none"
                        />
                        <p className="mt-1 text-[11px] text-stone-500">開啟時預設為今日；同一日期套用到所有勾選專案。</p>
                      </div>
                      <ul className="max-h-48 space-y-1 overflow-y-auto rounded-xl border border-stone-200 bg-stone-50 p-3 text-sm">
                        {selectedKolRemitRows.map((r) => {
                          const draft = kolRemitDrafts[r.專案ID];
                          const amt =
                            draft?.匯款金額 ||
                            (r.請款方式 === "勞務報酬"
                              ? r.實領金額 || r.給付總額 || r.KOL費用未稅
                              : r.KOL費用未稅);
                          return (
                            <li key={r.專案ID} className="flex justify-between gap-2">
                              <span className="min-w-0 truncate text-stone-700">
                                {r.KOL名稱} · {r.專案名稱}
                              </span>
                              <span className="shrink-0 text-right tabular-nums font-semibold text-stone-900">
                                <span className="block">{formatAmount(amt)}</span>
                                {r.請款方式 === "勞務報酬" ? null : (
                                  <span className="block text-[11px] font-medium text-stone-500">
                                    含稅 {formatAmount(String(kolUntaxedToTaxIncludedAmount(r.KOL費用未稅)))}
                                  </span>
                                )}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                    <footer className="flex justify-end gap-3 border-t border-stone-200 px-5 py-4">
                      <button
                        type="button"
                        disabled={kolRemitBatchSaving}
                        onClick={() => setKolRemitBatchOpen(false)}
                        className="rounded-xl border border-stone-300 px-4 py-2 text-sm font-semibold text-stone-600 hover:bg-stone-50 disabled:opacity-50"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={kolRemitBatchSaving || !kolRemitBatchDate}
                        onClick={() => void submitKolRemitBatch()}
                        className="rounded-xl bg-emerald-600 px-5 py-2 text-sm font-bold text-white shadow hover:bg-emerald-500 disabled:opacity-50"
                      >
                        {kolRemitBatchSaving ? "登記中…" : "確認登記匯款"}
                      </button>
                    </footer>
                  </div>
                </div>
              ) : null}
            </>
          )}

          {financeSubTab === "kolPortalView" && canPreviewKolPortalView && (
            <>
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <p className="text-[11px] text-stone-500">
                  選擇 KOL 後以<strong className="text-stone-700">新分頁唯讀</strong>開啟與老師相同的入口（執行中／可請款／待匯款／已匯款／暫緩）。不可代填請款。
                </p>
                <input
                  type="text"
                  value={kolPortalPreviewSearch}
                  onChange={(e) => setKolPortalPreviewSearch(e.target.value)}
                  placeholder="搜尋 KOL 名稱、PartnerID…"
                  className="w-full min-w-0 max-w-60 rounded-full border border-stone-200 bg-stone-50 px-3.5 py-1.5 text-xs text-stone-800 placeholder:text-stone-500 focus:border-amber-500/60 focus:outline-none"
                />
              </div>
              {kolPortalPreviewError && (
                <p className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800">{kolPortalPreviewError}</p>
              )}
              <div className="overflow-x-auto rounded-xl border border-stone-200/90">
                {kolPortalPreviewLoading ? (
                  <p className="px-4 py-8 text-center text-stone-500">載入中…</p>
                ) : searchedKolPortalPreviewOptions.length === 0 ? (
                  <p className="px-4 py-8 text-center text-stone-500">
                    {kolPortalPreviewOptions.length === 0
                      ? "尚無掛名專案的 KOL 可預覽。"
                      : "沒有符合搜尋的 KOL。"}
                  </p>
                ) : (
                  <table className="min-w-full divide-y divide-stone-200">
                    <thead className="bg-stone-100">
                      <tr>
                        <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-stone-600">KOL</th>
                        <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-stone-600">PartnerID</th>
                        <th className="px-4 py-3 text-right text-xs font-bold uppercase tracking-wider text-stone-600">專案數</th>
                        <th className="px-4 py-3 text-center text-xs font-bold uppercase tracking-wider text-stone-600">操作</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-200 bg-white">
                      {searchedKolPortalPreviewOptions.map((opt) => (
                        <tr key={opt.partnerId} className="hover:bg-amber-50/40">
                          <td className="px-4 py-3 text-sm font-semibold text-stone-900">{opt.partnerName}</td>
                          <td className="px-4 py-3 text-xs font-mono text-stone-500">{opt.partnerId}</td>
                          <td className="px-4 py-3 text-right text-sm tabular-nums text-stone-700">{opt.projectCount}</td>
                          <td className="px-4 py-3 text-center">
                            <button
                              type="button"
                              onClick={() => openKolPortalPreview(opt.partnerId)}
                              className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-sky-500"
                            >
                              開啟老師視角
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </>
          )}

          {financeSubTab === "byProject" && (
            <>
              <div className="mb-4 flex flex-wrap items-center justify-end gap-3">
                <input
                  type="text"
                  value={financeSearch}
                  onChange={(e) => setFinanceSearch(e.target.value)}
                  placeholder="搜尋專案ID、專案名稱、金額、日期…"
                  className="w-full min-w-0 max-w-60 rounded-full border border-stone-200 bg-stone-50 px-3.5 py-1.5 text-xs text-stone-800 placeholder:text-stone-500 focus:border-amber-500/60 focus:outline-none"
                />
              </div>
              {financeEditError && (
                <p className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800">{financeEditError}</p>
              )}
              {finance.length > 0 && (
                <p className="mb-2 text-[11px] text-stone-500">
                  廠商付款日期由發票清冊入帳後自動帶入並同步至分潤表。員工分潤請至「員工分潤付款」勾選後按「標記已付款」；員工分潤日期於該專案全員付清後自動帶入。此處日期欄位不可手動填寫。
                </p>
              )}
              <div className="overflow-x-auto rounded-xl border border-stone-200/90">
                {finance.length === 0 ? (
                  <p className="px-4 py-8 text-center text-stone-500">尚無財務資料（專案建立後會自動對應一列）</p>
                ) : (
                  <table className="min-w-full divide-y divide-stone-200">
                    <thead className="bg-stone-100">
                      <tr>
                        {financeVisibleCols.map((k) => (
                          <th
                            key={k}
                            className={
                              k === "專案ID" || k === "專案名稱"
                                ? "px-4 py-3.5 text-left text-xs font-bold uppercase tracking-wider text-amber-800"
                                : "px-4 py-3.5 text-left text-xs font-bold uppercase tracking-wider text-stone-600"
                            }
                          >
                            {tableColumnLabels.finance?.[k] ?? k}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-200 bg-amber-50/40">
                      {searchedFinance.length === 0 ? (
                        <tr>
                          <td colSpan={financeVisibleCols.length || 9} className="px-4 py-8 text-center text-base font-medium text-stone-500">
                            沒有符合搜尋結果
                          </td>
                        </tr>
                      ) : (
                        visibleFinanceRows.map((row, i) => {
                          const fid = String(row.專案ID ?? "").trim();
                          const financeSaving = fid !== "" && financeEditSaving專案ID === fid;
                          return (
                            <tr key={fid || `fin-row-${i}`} className="hover:bg-amber-50/80">
                              {financeVisibleCols.map((k) => {
                                const v = (row as unknown as Record<string, unknown>)[k];
                                const str = String(v ?? "—");
                                if (k === "專案ID") {
                                  return (
                                    <td key={k} className="whitespace-nowrap px-4 py-3.5 text-sm font-medium text-stone-900">
                                      {str}
                                    </td>
                                  );
                                }
                                if (k === "專案名稱") {
                                  return (
                                    <td
                                      key={k}
                                      className="min-w-[12rem] max-w-[22rem] break-words whitespace-normal px-4 py-3.5 text-sm leading-snug text-stone-700"
                                      title={str !== "—" ? str : undefined}
                                    >
                                      {str}
                                    </td>
                                  );
                                }
                                if (!fid || !isFinanceByProjectEditableColumn(k)) {
                                  return (
                                    <td key={k} className="whitespace-nowrap px-4 py-3.5 text-sm text-stone-600">
                                      {str}
                                    </td>
                                  );
                                }
                                const rawVal = v == null ? "" : String(v);
                                const dateVal = normalizeDateForInput(rawVal);
                                const finDateInputCls =
                                  "w-full min-w-[9.5rem] max-w-[11rem] rounded border border-stone-200 bg-white px-1.5 py-1 text-xs font-sans tabular-nums text-stone-800 focus:border-amber-500/60 focus:outline-none disabled:opacity-60 [color-scheme:light]";
                                return (
                                  <td key={k} className="min-w-[9.5rem] max-w-[11rem] px-2 py-2 align-middle">
                                    <input
                                      type="date"
                                      value={dateVal}
                                      disabled={financeSaving}
                                      title={rawVal && rawVal !== dateVal ? `已正規化為西元日期；原值：${rawVal}` : undefined}
                                      onChange={(e) => {
                                        setFinanceEditError(null);
                                        const next = e.target.value;
                                        setFinance((prev) =>
                                          prev.map((r) =>
                                            String(r.專案ID ?? "").trim() === fid ? { ...r, [k]: next } : r
                                          )
                                        );
                                      }}
                                      onBlur={() => {
                                        void persistFinanceRowBy專案ID(fid);
                                      }}
                                      className={finDateInputCls}
                                    />
                                  </td>
                                );
                              })}
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                )}
              </div>
              {searchedFinance.length > visibleFinanceRows.length && (
                <p className="mt-2 text-right text-xs text-stone-500">載入中 {visibleFinanceRows.length} / {searchedFinance.length}</p>
              )}
            </>
          )}

          {financeSubTab === "invoiceReview" &&
            (me?.role === "董事長" || me?.role === "會計") && (
            <InvoiceReviewPanel canReview />
          )}

          {financeSubTab === "invoices" && (
            <>
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap gap-2">
                  {isInvoiceEInvoiceLive() ? (
                  <Link
                    href="/invoice"
                    className="rounded-xl border border-sky-600 bg-sky-600 px-4 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-sky-700"
                  >
                    開立發票
                  </Link>
                  ) : (
                    <span
                      title={invoiceEInvoiceLockedMessage()}
                      className="rounded-xl border border-stone-200 bg-stone-100 px-4 py-2 text-xs font-bold text-stone-400"
                    >
                      開立發票（{invoiceEInvoiceLaunchLabel()} 開放）
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={refreshingAmegoStatus}
                    onClick={() => void refreshAmegoInvoiceStatuses()}
                    title="只對尚未「完成／作廢」的字軌發票向光貿查詢上傳狀態；平常不會自動查"
                    className="rounded-xl border border-sky-300 bg-white px-4 py-2 text-xs font-bold text-sky-900 shadow-sm transition hover:bg-sky-50 disabled:opacity-60"
                  >
                    {refreshingAmegoStatus ? "刷新狀態中…" : "刷新光貿狀態"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setInvoiceCreateError(null);
                      setInvoiceDraftRows([emptyInvoiceDraftRow(), emptyInvoiceDraftRow(), emptyInvoiceDraftRow()]);
                      try {
                        const p = localStorage.getItem(LS_INVOICE_PREFIX);
                        const pad = localStorage.getItem(LS_INVOICE_PAD);
                        const next = localStorage.getItem(LS_INVOICE_NEXT);
                        if (p !== null) setInvoiceSeqPrefix(p);
                        if (pad !== null) setInvoiceSeqPad(pad);
                        if (next !== null && String(next).trim() !== "") setInvoiceSeqStart(String(next));
                        else setInvoiceSeqStart("1");
                      } catch {
                        setInvoiceSeqStart("1");
                      }
                      setInvoiceSeqCount("3");
                      setShowInvoiceCreateModal(true);
                    }}
                    className="rounded-xl border border-amber-400/80 bg-amber-500 px-4 py-2 text-xs font-bold text-slate-900 shadow-sm shadow-amber-200/40 transition hover:bg-amber-400"
                  >
                    新增發票（批次）
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setInvoiceCreateError(null);
                      setInvoicePasteText("");
                      setShowInvoicePasteImportModal(true);
                    }}
                    className="rounded-xl border border-amber-400/80 bg-white px-4 py-2 text-xs font-bold text-amber-900 shadow-sm shadow-amber-100/40 transition hover:bg-amber-50"
                  >
                    貼上匯入
                  </button>
                </div>
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <label className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-stone-400">
                    排序
                    <select
                      value={invoiceListDateSortMode}
                      onChange={(e) =>
                        setInvoiceListDateSortMode(e.target.value === "dateAsc" ? "dateAsc" : "dateDesc")
                      }
                      className="rounded-full border border-stone-200 bg-stone-50 px-3 py-1.5 text-xs font-semibold normal-case tracking-normal text-stone-800 focus:border-amber-500/60 focus:outline-none"
                    >
                      <option value="dateDesc">新 → 舊（號碼大到小）</option>
                      <option value="dateAsc">舊 → 新（號碼小到大）</option>
                    </select>
                  </label>
                  <input
                    type="text"
                    value={invoicesSearch}
                    onChange={(e) => setInvoicesSearch(e.target.value)}
                    placeholder="搜尋專案ID、發票號碼…"
                    className="w-full min-w-0 max-w-60 rounded-full border border-stone-200 bg-stone-50 px-3.5 py-1.5 text-xs text-stone-800 placeholder:text-stone-500 focus:border-amber-500/60 focus:outline-none"
                  />
                </div>
              </div>
              <div className="mb-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-stone-400">入帳</span>
                    <div className="flex gap-0.5 rounded-lg border border-stone-200 bg-stone-50/90 p-0.5">
                      {invoiceLedgerTabs.map((tab) => (
                        <button
                          key={tab.key}
                          type="button"
                          onClick={() => {
                            setInvoiceLedgerTab(tab.key);
                            setInvoiceMonthTab("all");
                            setSelectedInvoiceIds([]);
                          }}
                          className={`shrink-0 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                            invoiceLedgerTab === tab.key
                              ? tab.key === "credited"
                                ? "bg-emerald-600 text-white shadow-sm"
                                : tab.key === "uncredited"
                                  ? "bg-stone-700 text-white shadow-sm"
                                  : "bg-amber-500 text-slate-900 shadow-sm"
                              : "text-stone-500 hover:bg-white hover:text-stone-900"
                          }`}
                        >
                          {tab.label}
                          <span className="ml-1 text-[10px] opacity-80">{tab.count}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                  {selectedInvoiceIds.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void persistSelectedDirtyInvoices()}
                        disabled={invoiceBatchSaving || selectedDirtyInvoiceIds.length === 0}
                        className="rounded-xl border border-amber-400 bg-amber-500 px-3 py-1.5 text-xs font-bold text-slate-900 shadow-sm transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
                        title={
                          selectedDirtyInvoiceIds.length === 0
                            ? "勾選列沒有未存檔變更"
                            : `將存檔 ${selectedDirtyInvoiceIds.length} 筆有變更的發票`
                        }
                      >
                        {invoiceBatchSaving
                          ? "批次存檔中…"
                          : `批次存檔 ${selectedDirtyInvoiceIds.length} 筆`}
                      </button>
                      <button
                        type="button"
                        onClick={() => exportSelectedInvoicesExcel()}
                        disabled={invoiceBatchSaving}
                        className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-800 transition hover:bg-emerald-100 disabled:opacity-60"
                      >
                        匯出 Excel {selectedInvoiceIds.length} 筆
                      </button>
                      <button
                        type="button"
                        onClick={() => void deleteInvoicesByIdList(selectedInvoiceIds)}
                        disabled={deletingInvoiceIds.length > 0 || invoiceBatchSaving}
                        className="rounded-xl border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-bold text-red-700 transition hover:bg-red-100 disabled:opacity-60"
                      >
                        刪除已選 {selectedInvoiceIds.length} 筆
                      </button>
                    </div>
                  )}
                </div>
                <div className="flex min-w-0 items-center gap-2">
                  <span className="shrink-0 text-[10px] font-bold uppercase tracking-wider text-stone-400">月份</span>
                  <div className="flex min-w-0 flex-1 gap-0.5 overflow-x-auto rounded-lg border border-stone-200/80 bg-white p-0.5">
                    {invoiceMonthTabs.map((tab) => (
                      <button
                        key={tab.key}
                        type="button"
                        onClick={() => {
                          setInvoiceMonthTab(tab.key);
                          setSelectedInvoiceIds([]);
                        }}
                        className={`shrink-0 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                          invoiceMonthTab === tab.key
                            ? "bg-stone-800 text-white"
                            : "text-stone-500 hover:bg-stone-100 hover:text-stone-900"
                        }`}
                      >
                        {tab.label}
                        <span className="ml-1 text-[10px] opacity-75">{tab.count}</span>
                      </button>
                    ))}
                  </div>
                </div>
                {(invoiceLedgerTab === "credited" || invoiceLedgerTab === "uncredited") && (
                  <p className="text-[11px] text-stone-500">
                    入帳分類以<strong>已按「存檔」</strong>的廠商付款日期為準；編輯中尚未存檔不會移動分頁。
                  </p>
                )}
                {invoiceLedgerTab === "credited" && (
                  <p className="text-[11px] text-emerald-800/90">
                    已入帳：廠商付款日期已存檔；月份依<strong>付款日期</strong>分組。可再搭配上方搜尋。
                  </p>
                )}
                {invoiceLedgerTab === "uncredited" && (
                  <p className="text-[11px] text-stone-600">
                    未入帳：廠商付款日期尚未存檔；月份依<strong>發票日期</strong>分組。可再搭配上方搜尋。
                  </p>
                )}
              </div>
              {invoiceEditError && (
                <p className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800">{invoiceEditError}</p>
              )}
              {amegoStatusRefreshMessage && !invoiceEditError ? (
                <p className="mb-2 rounded-lg bg-sky-50 px-3 py-2 text-xs text-sky-900">{amegoStatusRefreshMessage}</p>
              ) : null}
              {invoiceAmountMismatchNotice && (
                <div
                  role="status"
                  className="mb-2 flex flex-wrap items-start justify-between gap-2 rounded-lg border-2 border-red-500 bg-red-50 px-3 py-2.5 text-xs font-semibold text-red-800 shadow-sm shadow-red-200/50"
                >
                  <p>
                    <span className="mr-1.5 inline-block rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-white">
                      金額不符
                    </span>
                    {invoiceAmountMismatchNotice}
                  </p>
                  <button
                    type="button"
                    onClick={() => setInvoiceAmountMismatchNotice(null)}
                    className="shrink-0 rounded border border-red-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-red-700 hover:bg-red-100"
                  >
                    關閉
                  </button>
                </div>
              )}
              {invoices.length > 0 && (
                <p className="mb-2 text-[11px] text-stone-500">
                  各欄可直接編輯；系統不會自動儲存。填好後可按該列「存檔」，或勾選多筆後按「批次存檔」。發票號碼不可空白。金額若與「專案總金額未稅×1.05」不符會標示警示（仍可存檔）。
                </p>
              )}
              <ListAmountSummary
                count={invoicesSortedForDisplay.length}
                amount={invoicesListTotal}
                label="發票金額合計"
              />
              <div className="overflow-x-auto rounded-xl border border-stone-200/90">
                {invoices.length === 0 ? (
                  <p className="px-4 py-8 text-center text-stone-500">尚無發票資料</p>
                ) : (
                  <>
                    <table className="min-w-full divide-y divide-stone-200">
                    <thead className="bg-stone-100">
                      <tr>
                        <th className="w-10 px-3 py-3.5 text-left">
                          <input
                            type="checkbox"
                            checked={
                              visibleInvoiceIds.length > 0 &&
                              visibleInvoiceIds.every((id) => selectedInvoiceIdSet.has(id))
                            }
                            disabled={invoiceBatchSaving}
                            onChange={(e) => {
                              setSelectedInvoiceIds((prev) => {
                                const next = new Set(prev);
                                if (e.target.checked) visibleInvoiceIds.forEach((id) => next.add(id));
                                else visibleInvoiceIds.forEach((id) => next.delete(id));
                                return [...next];
                              });
                            }}
                            className="h-4 w-4 rounded border-stone-300 text-amber-500"
                            aria-label="選取目前顯示發票"
                          />
                        </th>
                        {invoicesVisibleCols.map((k) => (
                          <th key={k} className={invoiceListThClass(k)}>
                            {tableColumnLabels.invoices?.[k] ?? k}
                          </th>
                        ))}
                        <th className="px-4 py-3.5 text-right text-xs font-bold uppercase tracking-wider text-stone-600">操作</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-200 bg-amber-50/40">
                      {invoicesSortedForDisplay.length === 0 ? (
                        <tr>
                          <td colSpan={(invoicesVisibleCols.length || 8) + 2} className="px-4 py-8 text-center text-base font-medium text-stone-500">
                            沒有符合搜尋結果
                          </td>
                        </tr>
                      ) : (
                        visibleInvoicesRows.map((inv, i) => {
                          const rowId = typeof inv.id === "string" && inv.id ? inv.id : null;
                          const saving =
                            rowId != null &&
                            (invoiceEditSavingId === rowId ||
                              (invoiceBatchSaving && selectedInvoiceIdSet.has(rowId) && invoiceDirtyIdSet.has(rowId)));
                          const dirty = rowId != null && invoiceDirtyIdSet.has(rowId);
                          const amountMismatch = getInvoiceAmountMismatch(inv, masterUntaxedByProjectId);
                          return (
                            <tr
                              key={rowId ?? `inv-row-${i}`}
                              className={
                                amountMismatch
                                  ? "bg-red-50/90 shadow-[inset_3px_0_0_0] shadow-red-500 hover:bg-red-100/80"
                                  : "hover:bg-amber-50/80"
                              }
                            >
                              <td className="px-3 py-2 align-middle">
                                {rowId ? (
                                  <input
                                    type="checkbox"
                                    checked={selectedInvoiceIdSet.has(rowId)}
                                    disabled={deletingInvoiceIdSet.has(rowId) || invoiceBatchSaving}
                                    onChange={(e) => {
                                      setSelectedInvoiceIds((prev) => {
                                        const next = new Set(prev);
                                        if (e.target.checked) next.add(rowId);
                                        else next.delete(rowId);
                                        return [...next];
                                      });
                                    }}
                                    className="h-4 w-4 rounded border-stone-300 text-amber-500 disabled:opacity-50"
                                    aria-label="選取此發票"
                                  />
                                ) : null}
                              </td>
                              {invoicesVisibleCols.map((k) => {
                                const v = (inv as unknown as Record<string, unknown>)[k];
                                if (!rowId) {
                                  if (k === "專案ID") {
                                    const pid = v == null ? "" : String(v).trim();
                                    const project = pid ? masterByProjectId.get(pid) : undefined;
                                    return (
                                      <td key={k} className="whitespace-nowrap px-4 py-3.5 text-sm font-medium text-stone-900">
                                        <span className="inline-flex items-center gap-1">
                                          <span>{pid || "—"}</span>
                                          <TaskProjectInfoButton
                                            project={project}
                                            showAmounts={canViewMasterAmountsForRow(project)}
                                          />
                                        </span>
                                      </td>
                                    );
                                  }
                                  const str = String(v ?? "—");
                                  const cellCls =
                                    k === "發票金額含稅" && str !== "—"
                                      ? "text-right text-base font-semibold tabular-nums text-stone-900"
                                      : "text-stone-600";
                                  return (
                                    <td key={k} className={`whitespace-nowrap px-4 py-3.5 text-sm ${cellCls}`}>
                                      {str}
                                    </td>
                                  );
                                }
                                const val = v == null ? "" : String(v);
                                const inputCls =
                                  "w-full min-w-[4rem] rounded border border-stone-200 bg-white px-2 py-1 text-xs text-stone-800 placeholder:text-stone-400 focus:border-amber-500/60 focus:outline-none disabled:opacity-60";
                                if (k === "專案ID") {
                                  const pid = val.trim();
                                  const project = pid ? masterByProjectId.get(pid) : undefined;
                                  return (
                                    <td key={k} className="min-w-[11rem] max-w-[18rem] px-2 py-2 align-middle">
                                      <div className="flex items-center gap-1">
                                        <div className="min-w-0 flex-1">
                                          <InvoiceProjectSearchSelect
                                            value={val}
                                            options={invoiceProjectOptions}
                                            disabled={saving}
                                            onChange={(projectId) => {
                                              setInvoiceEditError(null);
                                              setInvoiceDirtyIds((prev) => (prev.includes(rowId) ? prev : [...prev, rowId]));
                                              setInvoices((prev) =>
                                                prev.map((r) => (r.id === rowId ? { ...r, 專案ID: projectId } : r))
                                              );
                                            }}
                                          />
                                        </div>
                                        <TaskProjectInfoButton
                                          project={project}
                                          showAmounts={canViewMasterAmountsForRow(project)}
                                        />
                                      </div>
                                    </td>
                                  );
                                }
                                if (k === "光貿上傳狀態") {
                                  const statusText = invoiceIsVoided(inv)
                                    ? String(inv.光貿上傳狀態 ?? "").trim() || "已作廢"
                                    : val.trim();
                                  const badge =
                                    statusText === "完成"
                                      ? "bg-emerald-100 text-emerald-800"
                                      : statusText === "錯誤" || statusText === "類型錯誤"
                                        ? "bg-red-100 text-red-800"
                                        : statusText === "已作廢" || statusText === "已註銷"
                                          ? "bg-stone-200 text-stone-700"
                                          : statusText
                                            ? "bg-amber-100 text-amber-900"
                                            : "bg-stone-100 text-stone-400";
                                  return (
                                    <td key={k} className="whitespace-nowrap px-2 py-2 align-middle">
                                      <span className={`inline-block rounded-md px-2 py-0.5 text-[11px] font-semibold ${badge}`}>
                                        {statusText || "—"}
                                      </span>
                                    </td>
                                  );
                                }
                                if (k === "備註") {
                                  return (
                                    <td key={k} className="max-w-[14rem] px-2 py-2 align-top">
                                      <textarea
                                        value={val}
                                        disabled={saving}
                                        rows={2}
                                        onChange={(e) => {
                                          setInvoiceEditError(null);
                                          setInvoiceDirtyIds((prev) => (prev.includes(rowId) ? prev : [...prev, rowId]));
                                          setInvoices((prev) =>
                                            prev.map((r) => (r.id === rowId ? { ...r, 備註: e.target.value } : r))
                                          );
                                        }}
                                        className={`${inputCls} max-w-full resize-y`}
                                      />
                                    </td>
                                  );
                                }
                                if (INVOICE_DATE_INPUT_KEYS.has(k)) {
                                  const rawDateVal = val;
                                  const dateInputVal = normalizeDateForInput(rawDateVal);
                                  return (
                                    <td key={k} className={INVOICE_DATE_CELL_CLS}>
                                      <input
                                        type="date"
                                        value={dateInputVal}
                                        disabled={saving}
                                        title={
                                          rawDateVal && rawDateVal !== dateInputVal
                                            ? `已正規化為西元日期；原值：${rawDateVal}`
                                            : undefined
                                        }
                                        onChange={(e) => {
                                          setInvoiceEditError(null);
                                          setInvoiceDirtyIds((prev) => (prev.includes(rowId) ? prev : [...prev, rowId]));
                                          setInvoices((prev) =>
                                            prev.map((r) =>
                                              r.id === rowId ? { ...r, [k]: e.target.value } : r
                                            )
                                          );
                                        }}
                                        className={INVOICE_DATE_INPUT_CLS}
                                      />
                                    </td>
                                  );
                                }
                                if (k === "收款對象") {
                                  return (
                                    <td key={k} className="min-w-[13rem] max-w-[22rem] px-3 py-2 align-middle">
                                      <input
                                        type="text"
                                        value={val}
                                        disabled={saving}
                                        onChange={(e) => {
                                          setInvoiceEditError(null);
                                          setInvoiceDirtyIds((prev) => (prev.includes(rowId) ? prev : [...prev, rowId]));
                                          setInvoices((prev) =>
                                            prev.map((r) => (r.id === rowId ? { ...r, 收款對象: e.target.value } : r))
                                          );
                                        }}
                                        className="w-full min-w-[11rem] rounded border border-stone-200 bg-white px-2.5 py-1 text-xs text-stone-800 placeholder:text-stone-400 focus:border-amber-500/60 focus:outline-none disabled:opacity-60"
                                      />
                                    </td>
                                  );
                                }
                                if (k === "發票金額含稅") {
                                  return (
                                    <td key={k} className="min-w-[7.5rem] max-w-[13rem] px-2 py-2 align-middle">
                                      <input
                                        type="text"
                                        inputMode="decimal"
                                        value={val}
                                        disabled={saving}
                                        title={
                                          amountMismatch
                                            ? formatInvoiceAmountMismatchDetail(amountMismatch)
                                            : undefined
                                        }
                                        onChange={(e) => {
                                          setInvoiceEditError(null);
                                          setInvoiceDirtyIds((prev) => (prev.includes(rowId) ? prev : [...prev, rowId]));
                                          setInvoices((prev) =>
                                            prev.map((r) => (r.id === rowId ? { ...r, 發票金額含稅: e.target.value } : r))
                                          );
                                        }}
                                        className={
                                          amountMismatch
                                            ? `${INVOICE_AMOUNT_INPUT_CLS} border-red-400 bg-red-50 ring-1 ring-red-300`
                                            : INVOICE_AMOUNT_INPUT_CLS
                                        }
                                      />
                                      {amountMismatch ? (
                                        <p
                                          className="mt-1 text-[10px] font-semibold leading-snug text-red-700"
                                          title={formatInvoiceAmountMismatchDetail(amountMismatch)}
                                        >
                                          <span className="mr-1 inline-block rounded bg-red-600 px-1 py-px text-[9px] font-bold text-white">
                                            金額不符
                                          </span>
                                          {formatInvoiceAmountMismatchDetail(amountMismatch)}
                                        </p>
                                      ) : null}
                                    </td>
                                  );
                                }
                                const wide = k === "發票號碼";
                                const voided = wide && invoiceIsVoided(inv);
                                return (
                                  <td
                                    key={k}
                                    className={`px-2 py-2 align-middle ${wide ? "min-w-[7rem] max-w-[11rem]" : "min-w-[4.5rem] max-w-[9rem]"}`}
                                  >
                                    <input
                                      type="text"
                                      value={val}
                                      disabled={saving}
                                      onChange={(e) => {
                                        setInvoiceEditError(null);
                                        setInvoiceDirtyIds((prev) => (prev.includes(rowId) ? prev : [...prev, rowId]));
                                        setInvoices((prev) =>
                                          prev.map((r) => (r.id === rowId ? { ...r, [k]: e.target.value } : r))
                                        );
                                      }}
                                      className={inputCls}
                                    />
                                    {voided ? <p className="mt-1 text-[10px] font-bold text-red-700">已作廢</p> : null}
                                  </td>
                                );
                              })}
                              <td className="whitespace-nowrap px-3 py-2 text-right align-middle">
                                {rowId ? (
                                  <div className="flex flex-col items-end gap-1.5">
                                    <div className="flex flex-wrap items-center justify-end gap-2">
                                      <PaymentCollectionLinkIcon
                                        專案ID={String(inv.專案ID ?? "").trim()}
                                        onViewSubmissions={() => setFinanceSubTab("collectionSubmissions")}
                                      />
                                      <button
                                        type="button"
                                        disabled={saving || bindingInvoiceExtra}
                                        onClick={() =>
                                          setInvoiceBindExtraId((cur) => (cur === rowId ? null : rowId))
                                        }
                                        className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-semibold text-stone-700 transition hover:bg-amber-50 disabled:opacity-50"
                                        title="同一發票號碼再對應另一專案；金額依該專案總金額未稅×1.05"
                                      >
                                        再綁專案
                                      </button>
                                      <button
                                        type="button"
                                        disabled={saving || !dirty || invoiceBatchSaving}
                                        onClick={() => void persistInvoiceRowById(rowId)}
                                        className={`rounded-lg px-2.5 py-1 text-xs font-bold transition ${
                                          dirty
                                            ? "border border-amber-500 bg-amber-500 text-slate-900 hover:bg-amber-400"
                                            : "border border-stone-200 bg-stone-50 text-stone-400"
                                        } disabled:opacity-60`}
                                      >
                                        {saving ? "存檔中…" : dirty ? "存檔" : "已儲存"}
                                      </button>
                                      {isEInvoiceTrackNumber(String(inv.發票號碼 ?? "")) ? (
                                        invoiceIsVoided(inv) ? (
                                          <span className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700">
                                            已作廢
                                          </span>
                                        ) : String(inv.光貿上傳狀態 ?? "").trim() === AMEGO_UPLOAD_STATUS_VOID_PENDING ? (
                                          <span className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-900">
                                            作廢處理中
                                          </span>
                                        ) : (
                                          <button
                                            type="button"
                                            disabled={
                                              voidingInvoice ||
                                              checkingVoidStatusNumber ===
                                                String(inv.發票號碼 ?? "").trim().toUpperCase()
                                            }
                                            onClick={() =>
                                              void beginVoidInvoice(String(inv.發票號碼 ?? "").trim().toUpperCase())
                                            }
                                            className="rounded-lg border border-red-300 bg-white px-2.5 py-1 text-xs font-semibold text-red-700 transition hover:bg-red-50 disabled:opacity-50"
                                          >
                                            {checkingVoidStatusNumber ===
                                            String(inv.發票號碼 ?? "").trim().toUpperCase()
                                              ? "查狀態…"
                                              : "作廢"}
                                          </button>
                                        )
                                      ) : null}
                                      <button
                                        type="button"
                                        disabled={deletingInvoiceIdSet.has(rowId)}
                                        onClick={() => void deleteInvoicesByIdList([rowId])}
                                        className="rounded-lg border border-red-200 bg-white px-2.5 py-1 text-xs font-semibold text-red-700 transition hover:bg-red-50 disabled:opacity-50"
                                      >
                                        {deletingInvoiceIdSet.has(rowId) ? "刪除中…" : "刪除"}
                                      </button>
                                    </div>
                                    {invoiceBindExtraId === rowId ? (
                                      <div className="w-56 text-left">
                                        <p className="mb-1 text-[10px] font-medium text-stone-500">
                                          選擇要再綁的專案（金額依該專案總金額未稅×1.05）
                                        </p>
                                        <InvoiceProjectSearchSelect
                                          value=""
                                          options={invoiceProjectOptions.filter(
                                            (opt) => opt.id !== String(inv.專案ID ?? "").trim()
                                          )}
                                          disabled={bindingInvoiceExtra}
                                          onChange={(projectId) => {
                                            if (projectId) void bindInvoiceToAnotherProject(rowId, projectId);
                                          }}
                                        />
                                      </div>
                                    ) : null}
                                  </div>
                                ) : null}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                  </>
                )}
              </div>
              {invoicesSortedForDisplay.length > 0 && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-stone-200/90 pt-3">
                  <p className="text-xs text-stone-600">
                    共 <strong className="tabular-nums text-stone-900">{invoicesSortedForDisplay.length}</strong> 筆
                    {invoicesSortedForDisplay.length > invoiceListPageSize && (
                      <span className="text-stone-500">
                        {" "}
                        · 第 {invoiceListPageSafe} / {invoiceListPageCount} 頁（每頁 {invoiceListPageSize} 筆）
                      </span>
                    )}
                  </p>
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-1.5 text-xs text-stone-600">
                      <span className="shrink-0 font-medium">每頁</span>
                      <select
                        value={invoiceListPageSize}
                        onChange={(e) => {
                          const n = Number(e.target.value);
                          if (INVOICE_LIST_PAGE_SIZE_OPTIONS.includes(n as InvoiceListPageSize)) {
                            setInvoiceListPageSize(n as InvoiceListPageSize);
                          }
                        }}
                        className="rounded-lg border border-stone-300 bg-white px-2 py-1.5 text-xs font-semibold text-stone-800 focus:border-amber-500/60 focus:outline-none"
                        aria-label="每頁顯示筆數"
                      >
                        {INVOICE_LIST_PAGE_SIZE_OPTIONS.map((n) => (
                          <option key={n} value={n}>
                            {n} 筆
                          </option>
                        ))}
                      </select>
                    </label>
                    {invoiceListPageCount > 1 && (
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={invoiceListPageSafe <= 1}
                          onClick={() => setInvoiceListPage((p) => Math.max(1, p - 1))}
                          className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 transition hover:bg-stone-50 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          上一頁
                        </button>
                        <span className="min-w-[5rem] text-center text-xs font-medium tabular-nums text-stone-600">
                          {invoiceListPageSafe} / {invoiceListPageCount}
                        </span>
                        <button
                          type="button"
                          disabled={invoiceListPageSafe >= invoiceListPageCount}
                          onClick={() => setInvoiceListPage((p) => Math.min(invoiceListPageCount, p + 1))}
                          className="rounded-lg border border-amber-400/80 bg-amber-500 px-3 py-1.5 text-xs font-bold text-slate-900 shadow-sm transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          下一頁
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </>
          )}

          {financeSubTab === "collectionSubmissions" && (
            <>
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs text-stone-500">
                  匯款方透過收款表單填寫的匯款資訊（只新增、不覆寫），供日後自動對帳。
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void refreshDashboardData(["paymentSubmissions"])}
                    className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                  >
                    重新整理
                  </button>
                  <input
                    type="text"
                    value={paymentSubmissionsSearch}
                    onChange={(e) => setPaymentSubmissionsSearch(e.target.value)}
                    placeholder="搜尋專案、匯款單位、末五碼…"
                    className="w-full min-w-0 max-w-72 rounded-full border border-stone-200 bg-stone-50 px-3.5 py-1.5 text-xs text-stone-800 placeholder:text-stone-500 focus:border-amber-500/60 focus:outline-none"
                  />
                </div>
              </div>
              <div className="overflow-x-auto rounded-xl border border-stone-200/90 bg-white shadow-sm">
                <table className="min-w-full divide-y divide-stone-200 text-sm">
                  <thead className="bg-sky-50">
                    <tr>
                      <th className="whitespace-nowrap px-3 py-3 text-left text-xs font-bold text-stone-600">提交時間</th>
                      <th className="whitespace-nowrap px-3 py-3 text-left text-xs font-bold text-stone-600">專案</th>
                      <th className="whitespace-nowrap px-3 py-3 text-left text-xs font-bold text-stone-600">匯款單位</th>
                      <th className="whitespace-nowrap px-3 py-3 text-left text-xs font-bold text-stone-600">匯款日期</th>
                      <th className="whitespace-nowrap px-3 py-3 text-right text-xs font-bold text-stone-600">匯款金額</th>
                      <th className="whitespace-nowrap px-3 py-3 text-left text-xs font-bold text-stone-600">末五碼</th>
                      <th className="whitespace-nowrap px-3 py-3 text-left text-xs font-bold text-stone-600">聯絡人</th>
                      <th className="min-w-[8rem] px-3 py-3 text-left text-xs font-bold text-stone-600">備註</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100">
                    {searchedPaymentSubmissions.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-4 py-10 text-center text-sm text-stone-500">
                          {paymentSubmissions.length === 0
                            ? "尚無收款申報。請在發票清冊或專案詳情產生收款連結，匯款方填寫後會出現於此。"
                            : "沒有符合搜尋結果"}
                        </td>
                      </tr>
                    ) : (
                      searchedPaymentSubmissions.map((r) => (
                        <tr key={r.id} className="hover:bg-sky-50/40">
                          <td className="whitespace-nowrap px-3 py-2.5 text-xs text-stone-600">
                            {formatTaipeiDateTime(r.submitted_at)}
                          </td>
                          <td className="px-3 py-2.5">
                            <p className="font-medium text-stone-900">{r.專案名稱}</p>
                            <p className="font-mono text-[11px] text-stone-500">{r.專案ID}</p>
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-stone-800">{r.匯款單位}</td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-stone-700">{r.匯款日期 || "—"}</td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums font-semibold text-stone-900">
                            {r.匯款金額 != null && String(r.匯款金額).trim() ? Number(r.匯款金額).toLocaleString("zh-TW") : "—"}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 font-mono text-stone-800">{r.匯款末五碼}</td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-xs text-stone-600">
                            {[r.聯絡人, r.聯絡Email, r.聯絡電話].filter(Boolean).join(" · ") || "—"}
                          </td>
                          <td className="max-w-[14rem] px-3 py-2.5 text-xs text-stone-600">
                            <span className="line-clamp-2 break-words">{r.備註 || "—"}</span>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {financeSubTab === "payments" && (
            <>
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  disabled={savingPayments}
                  onClick={async () => {
                    setPaymentEditError(null);
                    setPaymentRecordsSearch("");
                    setSavingPayments(true);
                    try {
                      const res = await fetch("/api/finance-payments", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ payments: [emptyPaymentRecordDraftRow()], allowBlank: true }),
                      });
                      const data = (await safeResJson(res)) as { ok?: boolean; error?: string; payments?: PaymentRecordRow[] };
                      if (!res.ok || !data.ok || !data.payments?.length) {
                        setPaymentEditError(data.error ?? "新增空白列失敗");
                        return;
                      }
                      setPaymentRecords((prev) => [...data.payments!, ...prev]);
                      setPaymentDirtyIds((prev) => [
                        ...data.payments!.map((p) => p.id).filter((id): id is string => Boolean(id)),
                        ...prev,
                      ]);
                    } catch (err: unknown) {
                      setPaymentEditError(err instanceof Error ? err.message : "新增空白列失敗");
                    } finally {
                      setSavingPayments(false);
                    }
                  }}
                  className="rounded-xl border border-emerald-500/70 bg-emerald-500 px-4 py-2 text-xs font-bold text-white shadow-sm shadow-emerald-200/40 transition hover:bg-emerald-400 disabled:opacity-60"
                >
                  {savingPayments ? "新增中…" : "+ 新增空白列"}
                </button>
                <input
                  type="text"
                  value={paymentRecordsSearch}
                  onChange={(e) => setPaymentRecordsSearch(e.target.value)}
                  placeholder="搜尋發票號碼、付款專案、付款對象…"
                  className="w-full min-w-0 max-w-72 rounded-full border border-stone-200 bg-stone-50 px-3.5 py-1.5 text-xs text-stone-800 placeholder:text-stone-500 focus:border-amber-500/60 focus:outline-none"
                />
              </div>
              {paymentEditError && (
                <p className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800">{paymentEditError}</p>
              )}
              {paymentRecords.length > 0 && (
                <p className="mb-2 text-[11px] text-stone-500">
                  各欄可直接編輯；系統不會自動儲存，填好後請按該列「存檔」。KOL 匯款列修改「付款日期」會同步更新 KOL 入口的結帳日期。
                </p>
              )}
              <ListAmountSummary
                count={searchedPaymentRecords.length}
                amount={paymentRecordsListTotal}
                label="付款金額合計"
              />
              <div className="overflow-x-auto rounded-xl border border-stone-200/90">
                {paymentRecords.length === 0 ? (
                  <p className="px-4 py-8 text-center text-stone-500">尚無付款記錄</p>
                ) : (
                  <table className="min-w-full divide-y divide-stone-200">
                    <thead className="bg-emerald-800">
                      <tr>
                        <th className="px-3 py-3 text-left text-xs font-bold uppercase tracking-wider text-white">No.</th>
                        {paymentRecordsVisibleCols.map((k) => (
                          <th key={k} className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-white">
                            {tableColumnLabels.paymentRecords?.[k] ?? k}
                          </th>
                        ))}
                        <th className="px-4 py-3 text-right text-xs font-bold uppercase tracking-wider text-white">操作</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-200 bg-white">
                      {searchedPaymentRecords.length === 0 ? (
                        <tr>
                          <td colSpan={(paymentRecordsVisibleCols.length || 6) + 2} className="px-4 py-8 text-center text-base font-medium text-stone-500">
                            沒有符合搜尋結果
                          </td>
                        </tr>
                      ) : (
                        visiblePaymentRecordsRows.map((payment, i) => {
                          const rowId = typeof payment.id === "string" && payment.id ? payment.id : null;
                          const saving = rowId != null && paymentEditSavingId === rowId;
                          const dirty = rowId != null && paymentDirtyIdSet.has(rowId);
                          return (
                            <tr key={rowId ?? `payment-row-${i}`} className="odd:bg-white even:bg-stone-50 hover:bg-emerald-50/70">
                              <td className="whitespace-nowrap px-3 py-2 text-xs font-medium text-stone-500">{i + 1}</td>
                              {paymentRecordsVisibleCols.map((k) => {
                                const v = (payment as unknown as Record<string, unknown>)[k];
                                const val = v == null ? "" : String(v);
                                if (!rowId) {
                                  return (
                                    <td key={k} className="whitespace-nowrap px-4 py-3 text-sm text-stone-600">
                                      {val || "—"}
                                    </td>
                                  );
                                }
                                const inputCls =
                                  "w-full min-w-[7rem] rounded border border-stone-200 bg-white px-2 py-1 text-xs text-stone-800 placeholder:text-stone-400 focus:border-emerald-500/60 focus:outline-none disabled:opacity-60";
                                if (k === "付款專案") {
                                  return (
                                    <td key={k} className="min-w-[12rem] px-2 py-2 align-middle">
                                      <InvoiceProjectSearchSelect
                                        value={val}
                                        options={invoiceProjectOptions}
                                        disabled={saving}
                                        onChange={(projectId) => {
                                          setPaymentEditError(null);
                                          setPaymentDirtyIds((prev) => (prev.includes(rowId) ? prev : [...prev, rowId]));
                                          setPaymentRecords((prev) =>
                                            prev.map((r) => (r.id === rowId ? { ...r, 付款專案: projectId } : r))
                                          );
                                        }}
                                      />
                                    </td>
                                  );
                                }
                                if (k === "付款對象") {
                                  return (
                                    <td key={k} className="min-w-[12rem] px-2 py-2 align-middle">
                                      <PaymentRecipientAutocomplete
                                        value={val}
                                        options={paymentRecipientSuggestions}
                                        disabled={saving}
                                        onChange={(next) => {
                                          setPaymentEditError(null);
                                          setPaymentDirtyIds((prev) => (prev.includes(rowId) ? prev : [...prev, rowId]));
                                          setPaymentRecords((prev) =>
                                            prev.map((r) => (r.id === rowId ? { ...r, 付款對象: next } : r))
                                          );
                                        }}
                                      />
                                    </td>
                                  );
                                }
                                if (k === "備註") {
                                  return (
                                    <td key={k} className="min-w-[12rem] max-w-[18rem] px-2 py-2 align-top">
                                      <textarea
                                        value={val}
                                        disabled={saving}
                                        rows={2}
                                        onChange={(e) => {
                                          setPaymentEditError(null);
                                          setPaymentDirtyIds((prev) => (prev.includes(rowId) ? prev : [...prev, rowId]));
                                          setPaymentRecords((prev) =>
                                            prev.map((r) => (r.id === rowId ? { ...r, 備註: e.target.value } : r))
                                          );
                                        }}
                                        className={`${inputCls} max-w-full resize-y`}
                                      />
                                    </td>
                                  );
                                }
                                return (
                                  <td key={k} className={`px-2 py-2 align-middle ${k === "付款專案" || k === "付款對象" ? "min-w-[12rem]" : "min-w-[8rem]"}`}>
                                    <input
                                      type={k === "付款日期" ? "date" : "text"}
                                      value={k === "付款日期" ? normalizeDateForInput(val) : val}
                                      disabled={saving}
                                      onChange={(e) => {
                                        setPaymentEditError(null);
                                        setPaymentDirtyIds((prev) => (prev.includes(rowId) ? prev : [...prev, rowId]));
                                        setPaymentRecords((prev) =>
                                          prev.map((r) => (r.id === rowId ? { ...r, [k]: e.target.value } : r))
                                        );
                                      }}
                                      className={inputCls}
                                    />
                                  </td>
                                );
                              })}
                              <td className="whitespace-nowrap px-3 py-2 text-right align-middle">
                                {rowId ? (
                                  <div className="flex flex-wrap items-center justify-end gap-2">
                                    <button
                                      type="button"
                                      disabled={saving || !dirty || deletingPaymentIdSet.has(rowId)}
                                      onClick={() => void persistPaymentRecordById(rowId)}
                                      className={`rounded-lg px-3 py-1 text-xs font-bold transition ${
                                        dirty
                                          ? "border border-emerald-500 bg-emerald-500 text-white hover:bg-emerald-400"
                                          : "border border-stone-200 bg-stone-50 text-stone-400"
                                      } disabled:opacity-60`}
                                    >
                                      {saving ? "存檔中…" : dirty ? "存檔" : "已儲存"}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={saving || deletingPaymentIdSet.has(rowId)}
                                      onClick={() => void deletePaymentRecordsByIdList([rowId])}
                                      className="rounded-lg border border-red-200 bg-white px-2.5 py-1 text-xs font-semibold text-red-700 transition hover:bg-red-50 disabled:opacity-50"
                                    >
                                      {deletingPaymentIdSet.has(rowId) ? "刪除中…" : "刪除"}
                                    </button>
                                  </div>
                                ) : null}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                )}
              </div>
              {searchedPaymentRecords.length > visiblePaymentRecordsRows.length && (
                <p className="mt-2 text-right text-xs text-stone-500">載入中 {visiblePaymentRecordsRows.length} / {searchedPaymentRecords.length}</p>
              )}
            </>
          )}
        </section>
        {financeSubTab === "invoices" && selectedInvoiceIds.length > 0 && (
          <div
            className={`fixed bottom-0 right-0 z-[35] border-t-2 border-amber-300/90 bg-gradient-to-r from-stone-100/98 via-amber-50/95 to-amber-50/90 px-3 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom,0px))] shadow-[0_-8px_24px_-4px_rgba(0,0,0,0.12)] backdrop-blur-sm sm:px-5 sm:pt-3 sm:pb-[max(0.75rem,env(safe-area-inset-bottom,0px))] ${me && tabSections.length > 0 ? (sidebarCollapsed ? "left-0 md:left-[4.25rem]" : "left-0 md:left-56") : "left-0"}`}
            role="status"
            aria-live="polite"
            aria-label="已勾選發票金額加總"
          >
            <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-end gap-x-3 gap-y-2 text-xs sm:text-sm">
              <span className="text-stone-600">
                已選 <strong className="tabular-nums text-stone-900">{selectedInvoiceIds.length}</strong> 筆
                {selectedDirtyInvoiceIds.length > 0 ? (
                  <>
                    {" "}
                    · 未存檔 <strong className="tabular-nums text-amber-900">{selectedDirtyInvoiceIds.length}</strong> 筆
                  </>
                ) : null}
              </span>
              <span className="hidden text-stone-300 sm:inline" aria-hidden>
                ·
              </span>
              <span className="font-semibold text-stone-700">發票金額含稅加總</span>
              <span className="text-base font-bold tabular-nums tracking-tight text-amber-950 sm:text-lg">
                {formatAmount(String(Math.round(selectedInvoicesTaxedAmountSum)))}
              </span>
              <button
                type="button"
                onClick={() => void persistSelectedDirtyInvoices()}
                disabled={invoiceBatchSaving || selectedDirtyInvoiceIds.length === 0}
                className="rounded-lg border border-amber-400 bg-amber-500 px-3 py-1.5 text-xs font-bold text-slate-900 shadow-sm transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50 sm:text-sm"
              >
                {invoiceBatchSaving
                  ? "批次存檔中…"
                  : `批次存檔${selectedDirtyInvoiceIds.length > 0 ? ` ${selectedDirtyInvoiceIds.length}` : ""}`}
              </button>
              <button
                type="button"
                onClick={() => exportSelectedInvoicesExcel()}
                disabled={invoiceBatchSaving}
                className="rounded-lg border border-emerald-300 bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white shadow-sm transition hover:bg-emerald-500 disabled:opacity-60 sm:text-sm"
              >
                匯出 Excel
              </button>
            </div>
          </div>
        )}
        </>
        )}
          </div>
        )}
      </div>
      </div>

      {voidInvoiceTarget ? (
        <VoidInvoiceModal
          target={voidInvoiceTarget}
          voiding={voidingInvoice}
          onCancel={() => setVoidInvoiceTarget(null)}
          onConfirm={(reason) => void voidInvoiceOnAmego(reason)}
        />
      ) : null}

      {/* 新增發票（可批次多列） */}
      {showInvoiceCreateModal && (
        <div className="fixed inset-0 z-[60] flex items-stretch justify-center bg-stone-900/35 p-2 backdrop-blur-sm sm:items-center sm:p-4">
          <div className="flex h-[min(100dvh-1rem,96vh)] w-full max-w-[96rem] flex-col overflow-hidden rounded-2xl border border-stone-200/90 bg-white shadow-2xl ring-1 ring-stone-200/80">
            <header className="flex shrink-0 flex-wrap items-start justify-between gap-2 border-b border-stone-200/90 bg-stone-100/90 px-4 py-3 sm:px-6">
              <div className="min-w-0">
                <h2 className="text-lg font-bold tracking-tight text-stone-900 sm:text-xl">新增發票</h2>
                <p className="mt-0.5 text-xs text-stone-500">
                  可一次建立多筆；每列須填發票號碼，空白列會自動略過。同一列可選多個專案，存檔後拆成多筆；預設依各專案「專案總金額未稅×1.05」帶入含稅金額。
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowInvoiceCreateModal(false);
                  setInvoiceCreateError(null);
                }}
                className="shrink-0 rounded-xl border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm font-semibold text-stone-600 hover:bg-stone-100"
              >
                關閉
              </button>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-3 py-3 sm:px-6">
              {invoiceCreateError && (
                <p className="mb-3 rounded-lg bg-amber-100 px-3 py-2 text-sm text-amber-800">{invoiceCreateError}</p>
              )}
              <div className="mb-4 rounded-xl border border-amber-200/90 bg-gradient-to-br from-amber-50/90 to-stone-50/80 p-3 sm:p-4">
                <p className="mb-2 text-xs font-bold text-amber-900">連號快速填寫</p>
                <p className="mb-3 text-[11px] leading-relaxed text-stone-600">
                  設定前綴與數字規則後，可一次加入多列或只填入「發票號碼仍空白」的列。設定會記在這台瀏覽器，下次開啟會帶入建議起號。
                </p>
                <div className="flex flex-wrap items-end gap-2 sm:gap-3">
                  <div>
                    <label className="mb-0.5 block text-[10px] font-semibold text-stone-500">前綴（可空）</label>
                    <input
                      type="text"
                      value={invoiceSeqPrefix}
                      onChange={(e) => setInvoiceSeqPrefix(e.target.value)}
                      placeholder="如 AB"
                      className="w-[6.5rem] rounded-lg border border-stone-300 bg-white px-2 py-1.5 text-xs text-stone-900"
                    />
                  </div>
                  <div>
                    <label className="mb-0.5 block text-[10px] font-semibold text-stone-500">起始數字</label>
                    <input
                      type="number"
                      min={0}
                      value={invoiceSeqStart}
                      onChange={(e) => setInvoiceSeqStart(e.target.value)}
                      className="w-24 rounded-lg border border-stone-300 bg-white px-2 py-1.5 text-xs text-stone-900"
                    />
                  </div>
                  <div>
                    <label className="mb-0.5 block text-[10px] font-semibold text-stone-500">筆數</label>
                    <input
                      type="number"
                      min={1}
                      max={200}
                      value={invoiceSeqCount}
                      onChange={(e) => setInvoiceSeqCount(e.target.value)}
                      className="w-16 rounded-lg border border-stone-300 bg-white px-2 py-1.5 text-xs text-stone-900"
                    />
                  </div>
                  <div>
                    <label className="mb-0.5 block text-[10px] font-semibold text-stone-500">數字補零位數</label>
                    <input
                      type="number"
                      min={0}
                      max={32}
                      placeholder="空＝不補"
                      value={invoiceSeqPad}
                      onChange={(e) => setInvoiceSeqPad(e.target.value)}
                      className="w-20 rounded-lg border border-stone-300 bg-white px-2 py-1.5 text-xs text-stone-900"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const padRaw = invoiceSeqPad.trim();
                      const padDigits = padRaw === "" ? 0 : Math.min(32, Math.max(0, parseInt(padRaw, 10) || 0));
                      const start = parseInt(String(invoiceSeqStart).trim(), 10);
                      const count = Math.min(200, Math.max(1, parseInt(String(invoiceSeqCount).trim(), 10) || 1));
                      if (!Number.isFinite(start) || start < 0) {
                        setInvoiceCreateError("請填有效起始數字（≥0）");
                        return;
                      }
                      const nums = buildSequentialInvoiceNumbers(invoiceSeqPrefix, start, count, padDigits);
                      const newRows = nums.map((發票號碼) => ({ ...emptyInvoiceDraftRow(), 發票號碼 }));
                      setInvoiceDraftRows((prev) => [...prev, ...newRows]);
                      const nextStart = start + count;
                      setInvoiceSeqStart(String(nextStart));
                      setInvoiceCreateError(null);
                      try {
                        localStorage.setItem(LS_INVOICE_NEXT, String(nextStart));
                        localStorage.setItem(LS_INVOICE_PREFIX, invoiceSeqPrefix);
                        localStorage.setItem(LS_INVOICE_PAD, invoiceSeqPad);
                      } catch {
                        /* ignore */
                      }
                    }}
                    className="rounded-lg bg-amber-500 px-3 py-2 text-xs font-bold text-slate-900 shadow-sm hover:bg-amber-400"
                  >
                    加入連號列
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const padRaw = invoiceSeqPad.trim();
                      const padDigits = padRaw === "" ? 0 : Math.min(32, Math.max(0, parseInt(padRaw, 10) || 0));
                      let n = parseInt(String(invoiceSeqStart).trim(), 10);
                      if (!Number.isFinite(n) || n < 0) {
                        setInvoiceCreateError("請填有效起始數字（≥0）");
                        return;
                      }
                      const prefix = invoiceSeqPrefix.trim();
                      let filled = 0;
                      setInvoiceDraftRows((prev) => {
                        const mapped = prev.map((row) => {
                          if (String(row.發票號碼 ?? "").trim() !== "") return row;
                          const numStr = padDigits > 0 ? String(n).padStart(padDigits, "0") : String(n);
                          n += 1;
                          filled += 1;
                          return { ...row, 發票號碼: `${prefix}${numStr}` };
                        });
                        return mapped;
                      });
                      if (filled === 0) {
                        setInvoiceCreateError("沒有「發票號碼為空白」的列可填入，請先新增空白列或使用上方加入連號列。");
                        return;
                      }
                      setInvoiceSeqStart(String(n));
                      setInvoiceCreateError(null);
                      try {
                        localStorage.setItem(LS_INVOICE_NEXT, String(n));
                        localStorage.setItem(LS_INVOICE_PREFIX, invoiceSeqPrefix);
                        localStorage.setItem(LS_INVOICE_PAD, invoiceSeqPad);
                      } catch {
                        /* ignore */
                      }
                    }}
                    className="rounded-lg border border-amber-600/40 bg-white px-3 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-50"
                  >
                    只填空白列
                  </button>
                </div>
                <p className="mt-2 text-[10px] text-stone-500">
                  例：前綴空白、起始 1、筆數 3、補零 8 → 00000001、00000002、00000003。例：前綴 SDH-、起始 100、不補零 → SDH-100、SDH-101…
                </p>
              </div>
              <div className="space-y-3">
                {invoiceDraftRows.map((row, rowIdx) => {
                  const draftInputCls =
                    "w-full rounded-lg border border-stone-200 bg-white px-2.5 py-2 text-sm text-stone-900 placeholder:text-stone-400 focus:border-amber-500/60 focus:outline-none";
                  const patchDraft = (key: string, value: string) => {
                    setInvoiceDraftRows((prev) => {
                      const next = [...prev];
                      next[rowIdx] = { ...next[rowIdx], [key]: value };
                      return next;
                    });
                  };
                  return (
                    <section
                      key={rowIdx}
                      className="rounded-xl border border-stone-200 bg-stone-50/60 p-3 shadow-sm sm:p-4"
                    >
                      <div className="mb-3 flex items-center justify-between gap-2">
                        <p className="text-xs font-bold text-stone-700">第 {rowIdx + 1} 筆</p>
                        <button
                          type="button"
                          disabled={invoiceDraftRows.length <= 1}
                          onClick={() => setInvoiceDraftRows((prev) => prev.filter((_, j) => j !== rowIdx))}
                          className="rounded-lg border border-red-200 bg-white px-2.5 py-1 text-xs font-semibold text-red-700 transition hover:bg-red-50 disabled:opacity-30"
                        >
                          刪除
                        </button>
                      </div>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                        <div className="sm:col-span-2 xl:col-span-4">
                          <label className="mb-1 block text-[11px] font-semibold text-stone-500">
                            {tableColumnLabels.invoices?.專案ID ?? "對應專案"}
                          </label>
                          <InvoiceProjectMultiSelect
                            value={row.專案ID ?? ""}
                            options={invoiceProjectOptions}
                            masterById={masterByProjectId}
                            canShowAmounts={canViewMasterAmountsForRow}
                            onChange={(projectIds) => patchDraft("專案ID", projectIds)}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-semibold text-stone-500">發票號碼</label>
                          <input
                            type="text"
                            value={row.發票號碼 ?? ""}
                            onChange={(e) => patchDraft("發票號碼", e.target.value)}
                            className={draftInputCls}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-semibold text-stone-500">發票日期</label>
                          <input
                            type="date"
                            value={normalizeDateForInput(row.發票日期 ?? "")}
                            onChange={(e) => patchDraft("發票日期", e.target.value)}
                            className={`${draftInputCls} [color-scheme:light]`}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-semibold text-stone-500">收款對象</label>
                          <input
                            type="text"
                            value={row.收款對象 ?? ""}
                            onChange={(e) => patchDraft("收款對象", e.target.value)}
                            className={draftInputCls}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-semibold text-stone-500">發票金額含稅</label>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={row.發票金額含稅 ?? ""}
                            onChange={(e) => patchDraft("發票金額含稅", e.target.value)}
                            className={`${INVOICE_AMOUNT_INPUT_CLS} max-w-none rounded-lg px-2.5 py-2 text-sm`}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-semibold text-stone-500">
                            {tableColumnLabels.invoices?.廠商付款日期 ?? "廠商實際付款日（入帳）"}
                          </label>
                          <input
                            type="date"
                            value={normalizeDateForInput(row.廠商付款日期 ?? "")}
                            onChange={(e) => patchDraft("廠商付款日期", e.target.value)}
                            className={`${draftInputCls} [color-scheme:light]`}
                          />
                        </div>
                        <div className="sm:col-span-2 xl:col-span-2">
                          <label className="mb-1 block text-[11px] font-semibold text-stone-500">備註</label>
                          <input
                            type="text"
                            value={row.備註 ?? ""}
                            onChange={(e) => patchDraft("備註", e.target.value)}
                            className={draftInputCls}
                          />
                        </div>
                      </div>
                    </section>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={() => setInvoiceDraftRows((prev) => [...prev, emptyInvoiceDraftRow()])}
                className="mt-3 rounded-lg border border-dashed border-stone-300 bg-stone-50/80 px-3 py-2 text-xs font-semibold text-stone-600 transition hover:border-amber-400 hover:bg-amber-50 hover:text-amber-900"
              >
                + 新增一列
              </button>
            </div>
            <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-stone-200/90 bg-stone-50/90 px-4 py-3 sm:px-6">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-stone-700">
                <input
                  type="checkbox"
                  checked={invoiceUseProjectAmounts}
                  onChange={(e) => setInvoiceUseProjectAmounts(e.target.checked)}
                  className="rounded border-stone-300 text-amber-500 focus:ring-amber-400"
                />
                依各專案「總金額未稅×1.05」帶入金額
              </label>
              <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowInvoiceCreateModal(false);
                  setInvoiceCreateError(null);
                }}
                className="rounded-xl border border-stone-300 bg-white px-4 py-2 text-sm font-semibold text-stone-600 hover:bg-stone-100"
              >
                取消
              </button>
              <button
                type="button"
                disabled={savingInvoices}
                onClick={async () => {
                  setInvoiceCreateError(null);
                  setSavingInvoices(true);
                  try {
                    const amountByProjectId = new Map<string, number>();
                    for (const m of masterList) {
                      const id = String(m.專案ID ?? "").trim();
                      if (id) amountByProjectId.set(id, masterRowUntaxedTotal(m));
                    }
                    const invoicesToSave = expandInvoiceDraftRowsForSave(invoiceDraftRows, {
                      useProjectAmounts: invoiceUseProjectAmounts,
                      amountByProjectId,
                    });
                    if (invoicesToSave.length === 0) {
                      setInvoiceCreateError("請至少填寫一筆發票號碼");
                      setSavingInvoices(false);
                      return;
                    }
                    const res = await fetch("/api/invoices", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ invoices: invoicesToSave }),
                    });
                    const data = (await safeResJson(res)) as { ok?: boolean; error?: string; invoices?: InvoiceRow[] };
                    if (!res.ok || !data.ok) {
                      setInvoiceCreateError(data.error ?? "新增失敗");
                      setSavingInvoices(false);
                      return;
                    }
                    if (data.invoices?.length) {
                      setInvoiceLedgerSnapshot((prev) => ({ ...prev, ...buildInvoiceLedgerSnapshot(data.invoices!) }));
                      setInvoices((prev) => sortInvoicesByInvoiceNumber([...data.invoices!, ...prev]));
                      const mismatched = data.invoices
                        .map((inv) => {
                          const m = getInvoiceAmountMismatch(inv, masterUntaxedByProjectId);
                          if (!m) return null;
                          const no = String(inv.發票號碼 ?? "").trim() || "（無號碼）";
                          return `${no}（預期 ${formatAmount(String(m.expectedTaxIncluded))}／實際 ${formatAmount(String(m.actualTaxIncluded))}）`;
                        })
                        .filter((s): s is string => Boolean(s));
                      if (mismatched.length > 0) {
                        setInvoiceAmountMismatchNotice(
                          `已新增 ${data.invoices.length} 筆，其中 ${mismatched.length} 筆金額與專案總金額未稅×1.05 不一致：${mismatched.join("、")}`
                        );
                      } else {
                        setInvoiceAmountMismatchNotice(null);
                      }
                    } else {
                      await refreshDashboardData(["invoices", "finance"]);
                    }
                    try {
                      localStorage.setItem(LS_INVOICE_PREFIX, invoiceSeqPrefix);
                      localStorage.setItem(LS_INVOICE_PAD, invoiceSeqPad);
                      localStorage.setItem(LS_INVOICE_NEXT, invoiceSeqStart);
                    } catch {
                      /* ignore */
                    }
                    setShowInvoiceCreateModal(false);
                  } catch (err: unknown) {
                    setInvoiceCreateError(err instanceof Error ? err.message : "新增失敗");
                  }
                  setSavingInvoices(false);
                }}
                className="rounded-xl bg-amber-500 px-4 py-2 text-sm font-bold text-slate-900 shadow shadow-amber-200/30 transition hover:bg-amber-400 disabled:opacity-50"
              >
                {savingInvoices ? "儲存中…" : "儲存"}
              </button>
              </div>
            </footer>
          </div>
        </div>
      )}

      {/* 貼上匯入發票（Google Sheet / CSV） */}
      {showInvoicePasteImportModal && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-stone-900/30 p-4 backdrop-blur-sm">
          <div className="flex max-h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-stone-200/90 bg-white shadow-2xl ring-1 ring-stone-200/80">
            <header className="flex shrink-0 flex-wrap items-start justify-between gap-2 border-b border-stone-200/90 bg-stone-100/90 px-4 py-3 sm:px-6">
              <div className="min-w-0">
                <h2 className="text-lg font-bold tracking-tight text-stone-900 sm:text-xl">貼上匯入發票</h2>
                <p className="mt-0.5 text-xs text-stone-500">
                  從 Google Sheet 複製含標題列的範圍後貼上。系統會自動對應同名與常見欄位，例如「發票開立日」、「收款日期」、「收款金額」。
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowInvoicePasteImportModal(false);
                  setInvoiceCreateError(null);
                }}
                className="shrink-0 rounded-xl border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm font-semibold text-stone-600 hover:bg-stone-100"
              >
                關閉
              </button>
            </header>
            <div className="min-h-0 flex-1 space-y-4 overflow-auto px-3 py-3 sm:px-6">
              {invoiceCreateError && (
                <p className="rounded-lg bg-amber-100 px-3 py-2 text-sm text-amber-800">{invoiceCreateError}</p>
              )}
              <div>
                <label className="mb-1.5 block text-xs font-bold text-stone-600">貼上 Google Sheet / CSV 內容</label>
                <textarea
                  value={invoicePasteText}
                  onChange={(e) => {
                    setInvoiceCreateError(null);
                    setInvoicePasteText(e.target.value);
                  }}
                  rows={8}
                  placeholder={"發票號碼\t發票開立日\t收款對象\t收款金額\t收款日期\nAB12345678\t2026/01/01\t某某公司\t10000\t2026/01/15"}
                  className="w-full rounded-xl border border-stone-300 bg-stone-50 px-3 py-2 text-xs font-medium text-stone-900 placeholder:text-stone-400 focus:border-amber-400/70 focus:outline-none focus:ring-2 focus:ring-amber-500/20"
                />
              </div>

              {invoicePasteText.trim() !== "" && (
                <div className="space-y-3">
                  {invoicePasteImport.error && (
                    <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800">{invoicePasteImport.error}</p>
                  )}
                  <div className="rounded-xl border border-stone-200/90 bg-stone-50/80 p-3">
                    <p className="mb-2 text-xs font-bold text-stone-700">欄位對應</p>
                    <div className="flex flex-wrap gap-2">
                      {invoicePasteImport.headers.map((header, idx) => {
                        const mapped = invoicePasteImport.mappedKeys[idx];
                        return (
                          <span
                            key={`${header}-${idx}`}
                            className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
                              mapped
                                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                                : "border-stone-200 bg-white text-stone-400"
                            }`}
                          >
                            {header || `第 ${idx + 1} 欄`} → {mapped || "略過"}
                          </span>
                        );
                      })}
                    </div>
                    <p className="mt-2 text-[11px] text-stone-500">
                      解析到 {invoicePasteImport.rows.length} 筆資料。未對應欄位會略過；發票號碼空白的列不會被後端新增。
                    </p>
                  </div>

                  {invoicePasteImport.rows.length > 0 && (
                    <div className="overflow-x-auto rounded-xl border border-stone-200/90">
                      <table className="min-w-[820px] w-full border-collapse text-xs">
                        <thead className="bg-stone-100">
                          <tr>
                            {INVOICE_DRAFT_KEYS.map((key) => (
                              <th key={key} className="whitespace-nowrap border-b border-stone-200 px-2 py-2 text-left font-semibold text-stone-600">
                                {tableColumnLabels.invoices?.[key] ?? key}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {invoicePasteImport.rows.slice(0, 20).map((row, rowIdx) => (
                            <tr key={rowIdx} className="odd:bg-white even:bg-stone-50">
                              {INVOICE_DRAFT_KEYS.map((key) => (
                                <td key={key} className="max-w-[14rem] truncate border-b border-stone-100 px-2 py-2 text-stone-700" title={row[key] || undefined}>
                                  {row[key] || "—"}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {invoicePasteImport.rows.length > 20 && (
                        <p className="px-3 py-2 text-right text-[11px] text-stone-500">只預覽前 20 筆，共 {invoicePasteImport.rows.length} 筆</p>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
            <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-stone-200/90 bg-stone-50/90 px-4 py-3 sm:px-6">
              <button
                type="button"
                onClick={() => {
                  setShowInvoicePasteImportModal(false);
                  setInvoiceCreateError(null);
                }}
                className="rounded-xl border border-stone-300 bg-white px-4 py-2 text-sm font-semibold text-stone-600 hover:bg-stone-100"
              >
                取消
              </button>
              <button
                type="button"
                disabled={savingInvoices || invoicePasteImport.rows.length === 0 || Boolean(invoicePasteImport.error)}
                onClick={async () => {
                  setInvoiceCreateError(null);
                  setSavingInvoices(true);
                  try {
                    const res = await fetch("/api/invoices", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ invoices: invoicePasteImport.rows }),
                    });
                    const data = (await safeResJson(res)) as { ok?: boolean; error?: string; invoices?: InvoiceRow[] };
                    if (!res.ok || !data.ok) {
                      setInvoiceCreateError(data.error ?? "匯入失敗");
                      setSavingInvoices(false);
                      return;
                    }
                    if (data.invoices?.length) {
                      setInvoiceLedgerSnapshot((prev) => ({ ...prev, ...buildInvoiceLedgerSnapshot(data.invoices!) }));
                      setInvoices((prev) => sortInvoicesByInvoiceNumber([...data.invoices!, ...prev]));
                    } else {
                      await refreshDashboardData(["invoices", "finance"]);
                    }
                    setShowInvoicePasteImportModal(false);
                    setInvoicePasteText("");
                  } catch (err: unknown) {
                    setInvoiceCreateError(err instanceof Error ? err.message : "匯入失敗");
                  }
                  setSavingInvoices(false);
                }}
                className="rounded-xl bg-amber-500 px-4 py-2 text-sm font-bold text-slate-900 shadow shadow-amber-200/30 transition hover:bg-amber-400 disabled:opacity-50"
              >
                {savingInvoices ? "匯入中…" : `確認匯入 ${invoicePasteImport.rows.length} 筆`}
              </button>
            </footer>
          </div>
        </div>
      )}

      {/* 新增付款記錄（可批次多列） */}
      {showPaymentCreateModal && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-stone-900/30 p-4 backdrop-blur-sm">
          <div className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-stone-200/90 bg-white shadow-2xl ring-1 ring-stone-200/80">
            <header className="flex shrink-0 flex-wrap items-start justify-between gap-2 border-b border-stone-200/90 bg-stone-100/90 px-4 py-3 sm:px-6">
              <div className="min-w-0">
                <h2 className="text-lg font-bold tracking-tight text-stone-900 sm:text-xl">新增付款記錄</h2>
                <p className="mt-0.5 text-xs text-stone-500">
                  可一次建立多筆；比照付款表欄位填寫發票號碼、付款日期、付款專案、付款對象與付款金額。
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowPaymentCreateModal(false);
                  setPaymentCreateError(null);
                }}
                className="shrink-0 rounded-xl border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm font-semibold text-stone-600 hover:bg-stone-100"
              >
                關閉
              </button>
            </header>
            <div className="min-h-0 flex-1 overflow-auto px-3 py-3 sm:px-6">
              {paymentCreateError && (
                <p className="mb-3 rounded-lg bg-amber-100 px-3 py-2 text-sm text-amber-800">{paymentCreateError}</p>
              )}
              <div className="overflow-x-auto rounded-lg border border-stone-200/90">
                <table className="min-w-[760px] w-full border-collapse text-xs">
                  <thead>
                    <tr className="bg-emerald-800 text-left">
                      {PAYMENT_RECORD_KEYS.map((k) => (
                        <th key={k} className="whitespace-nowrap border-b border-emerald-900/30 px-2 py-2 font-semibold text-white">
                          {tableColumnLabels.paymentRecords?.[k] ?? k}
                        </th>
                      ))}
                      <th className="w-14 border-b border-emerald-900/30 px-1 py-2 text-center font-semibold text-white">　</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paymentDraftRows.map((row, rowIdx) => (
                      <tr key={rowIdx} className="bg-white">
                        {PAYMENT_RECORD_KEYS.map((k) => (
                          <td key={k} className="border-b border-stone-100 p-1 align-top">
                            {k === "付款對象" ? (
                              <PaymentRecipientAutocomplete
                                value={row[k] ?? ""}
                                options={paymentRecipientSuggestions}
                                onChange={(next) => {
                                  setPaymentDraftRows((prev) => {
                                    const nextRows = [...prev];
                                    nextRows[rowIdx] = { ...nextRows[rowIdx], 付款對象: next };
                                    return nextRows;
                                  });
                                }}
                              />
                            ) : (
                              <input
                                type={k === "付款日期" ? "date" : "text"}
                                value={row[k] ?? ""}
                                onChange={(e) => {
                                  const v = e.target.value;
                                  setPaymentDraftRows((prev) => {
                                    const next = [...prev];
                                    next[rowIdx] = { ...next[rowIdx], [k]: v };
                                    return next;
                                  });
                                }}
                                className="w-full min-w-[5rem] rounded border border-stone-200 bg-stone-50 px-1.5 py-1.5 text-stone-900 focus:border-emerald-500/70 focus:outline-none"
                              />
                            )}
                          </td>
                        ))}
                        <td className="border-b border-stone-100 p-1 text-center align-top">
                          <button
                            type="button"
                            disabled={paymentDraftRows.length <= 1}
                            onClick={() => setPaymentDraftRows((prev) => prev.filter((_, j) => j !== rowIdx))}
                            className="text-[11px] font-medium text-stone-400 hover:text-red-600 disabled:opacity-30"
                          >
                            刪列
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <button
                type="button"
                onClick={() => setPaymentDraftRows((prev) => [...prev, emptyPaymentRecordDraftRow()])}
                className="mt-3 rounded-lg border border-dashed border-stone-300 bg-stone-50/80 px-3 py-2 text-xs font-semibold text-stone-600 transition hover:border-emerald-500 hover:bg-emerald-50 hover:text-emerald-900"
              >
                + 新增一列
              </button>
            </div>
            <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-stone-200/90 bg-stone-50/90 px-4 py-3 sm:px-6">
              <button
                type="button"
                onClick={() => {
                  setShowPaymentCreateModal(false);
                  setPaymentCreateError(null);
                }}
                className="rounded-xl border border-stone-300 bg-white px-4 py-2 text-sm font-semibold text-stone-600 hover:bg-stone-100"
              >
                取消
              </button>
              <button
                type="button"
                disabled={savingPayments}
                onClick={async () => {
                  setPaymentCreateError(null);
                  setSavingPayments(true);
                  try {
                    const res = await fetch("/api/finance-payments", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ payments: paymentDraftRows }),
                    });
                    const data = (await safeResJson(res)) as { ok?: boolean; error?: string; payments?: PaymentRecordRow[] };
                    if (!res.ok || !data.ok) {
                      setPaymentCreateError(data.error ?? "新增失敗");
                      setSavingPayments(false);
                      return;
                    }
                    if (data.payments?.length) {
                      setPaymentRecords((prev) => [...data.payments!, ...prev]);
                    } else {
                      await refreshDashboardData(["payments"]);
                    }
                    setShowPaymentCreateModal(false);
                  } catch (err: unknown) {
                    setPaymentCreateError(err instanceof Error ? err.message : "新增失敗");
                  }
                  setSavingPayments(false);
                }}
                className="rounded-xl bg-emerald-500 px-4 py-2 text-sm font-bold text-white shadow shadow-emerald-200/30 transition hover:bg-emerald-400 disabled:opacity-50"
              >
                {savingPayments ? "儲存中…" : "儲存"}
              </button>
            </footer>
          </div>
        </div>
      )}

      {/* 大總表 新增專案 Modal */}
      {showCreateMaster && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-stone-900/30 backdrop-blur-sm">
          <div className="max-h-[90vh] w-full max-w-3xl overflow-hidden rounded-2xl border border-stone-200/90 bg-white shadow-2xl ring-1 ring-stone-200/80">
            <form
              className="flex max-h-[90vh] flex-col"
              onSubmit={async (e) => {
                e.preventDefault();
                setCreateError(null);
                if (!createForm.專案ID.trim()) {
                  setCreateError("請填寫專案ID");
                  return;
                }
                if (createSimilarMatches.length > 0 && !createSimilarAck) {
                  setCreateError("這位老師已有名稱相近的專案。請在 KOL 名稱下方勾選確認後再儲存。");
                  document.getElementById("create-similar-notice")?.scrollIntoView({ behavior: "smooth", block: "center" });
                  return;
                }
                setCreating(true);
                try {
                  const res = await fetch("/api/master", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    cache: "no-store",
                    body: JSON.stringify({
                    ...createForm,
                    專案營收: calc專案營收(createForm.專案總金額未稅, createForm.專案成本, createForm.KOL費用未稅),
                    confirmSimilarName: createSimilarAck,
                  }),
                  });
                  const data = (await safeResJson(res)) as {
                    ok?: boolean;
                    error?: string;
                    code?: string;
                    master?: MasterRow;
                  };
                  if (!res.ok || !data.ok || !data.master) {
                    setCreateError(
                      data.code === "similar_project"
                        ? (data.error ?? "已有名稱很接近的專案，請確認後再建立")
                        : (data.error ?? "新增失敗")
                    );
                    if (data.code === "similar_project") setCreateSimilarAckKey("");
                    setCreating(false);
                    return;
                  }
                  setMasterList((prev) => [data.master!, ...prev]);
                  await refreshDashboardData(["master", "payout", "finance"]);
                  setCreating(false);
                  setShowCreateMaster(false);
                  setCreateMasterCopyFromLabel(null);
                } catch (err: unknown) {
                  setCreateError(err instanceof Error ? err.message : "新增失敗");
                  setCreating(false);
                }
              }}
            >
              <header className="flex items-center justify-between border-b border-stone-200/90 bg-stone-100/90 px-6 py-4">
                <h2 className="text-xl font-bold tracking-tight text-stone-900">
                  {createMasterCopyFromLabel ? "複製專案（新增草稿）" : "新增大總表專案"}
                </h2>
                <button
                  type="button"
                  onClick={() => closeCreateMasterModal()}
                  className="rounded-xl border border-stone-300 bg-stone-50 px-4 py-2 text-sm font-semibold text-stone-600 transition hover:bg-amber-50 hover:text-amber-800"
                >
                  關閉
                </button>
              </header>
              <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
                {createError && <p className="rounded-lg bg-amber-100/90 px-3 py-2 text-sm font-medium text-amber-800">{createError}</p>}
                {createMasterCopyFromLabel && (
                  <p className="rounded-lg border border-amber-200 bg-amber-50/90 px-3 py-2 text-sm text-amber-950">
                    已從 <strong className="font-semibold">{createMasterCopyFromLabel}</strong> 複製。
                    金額欄位未帶入，請重新填寫後再儲存；不會複製任務、財務、發票或分潤。
                  </p>
                )}

                <section>
                  <h3 className="mb-3 text-base font-bold text-amber-800">基本資料</h3>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-4">
                    <div>
                      <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-stone-500">專案ID</label>
                      <div className="rounded-xl border border-stone-300 bg-stone-50 px-3 py-2.5 text-sm font-semibold text-stone-900">
                        {createForm.專案ID}
                      </div>
                      <p className="mt-1 text-xs font-medium text-stone-500">自動產生（SDH-日期時間-隨機碼）</p>
                    </div>
                    <InputField label="專案名稱" value={createForm.專案名稱} onChange={(v) => setCreateForm((f) => ({ ...f, 專案名稱: v }))} />
                    <SelectField
                      label="專案類型"
                      value={createForm.專案類型}
                      onChange={(v) =>
                        setCreateForm((f) => ({
                          ...f,
                          專案類型: v,
                          專案營收: calc專案營收(f.專案總金額未稅, f.專案成本, f.KOL費用未稅),
                        }))
                      }
                      options={projectTypesOptions}
                    />
                    <SelectField
                      label="專案狀態"
                      value={createForm.專案狀態}
                      onChange={(v) => setCreateForm((f) => ({ ...f, 專案狀態: v }))}
                      options={[...new Set([...projectStatusOptions, createForm.專案狀態].filter(Boolean))]}
                    />
                    <div className="rounded-xl border border-stone-300 bg-stone-50 px-3 py-2.5">
                      <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium text-stone-700">
                        <input
                          type="checkbox"
                          checked={createForm.長期案}
                          onChange={(e) => setCreateForm((f) => ({ ...f, 長期案: e.target.checked }))}
                          className="h-4 w-4 rounded border-stone-300 text-amber-500 focus:ring-amber-500/40"
                        />
                        長期案（定期請款）
                      </label>
                    </div>
                    <DateField label="開案日期" value={createForm.開案日期} onChange={(v) => setCreateForm((f) => ({ ...f, 開案日期: v }))} />
                    <div>
                      <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500">狀態確認日期</p>
                      <p className="text-sm font-medium text-stone-700">
                        {createForm.狀態確認日期?.trim() ? createForm.狀態確認日期 : "—"}
                      </p>
                      <p className="mt-0.5 text-xs text-stone-400">開案／編輯時自動寫入當日</p>
                    </div>
                    <DateField
                      label="廠商預計付款日"
                      value={createForm.廠商預計付款日}
                      onChange={(v) => setCreateForm((f) => ({ ...f, 廠商預計付款日: v }))}
                    />
                    <InputField label="專案資料夾" value={createForm.專案資料夾} onChange={(v) => setCreateForm((f) => ({ ...f, 專案資料夾: v }))} className="col-span-2" />
                    <div className="col-span-2">
                      <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-stone-500">
                        母專案（子專案選填）
                      </label>
                      <InvoiceProjectSearchSelect
                        value={createForm.母專案ID}
                        options={invoiceProjectOptions}
                        onChange={(projectId) => setCreateForm((f) => ({ ...f, 母專案ID: projectId }))}
                        placeholder="搜尋母專案名稱…"
                        clearLabel="無母專案（獨立專案）"
                        inputClassName="w-full rounded-xl border border-stone-300 bg-stone-50 px-3 py-2.5 text-sm font-medium text-stone-900 placeholder:text-stone-400 focus:border-amber-400/70 focus:outline-none focus:ring-2 focus:ring-amber-500/20"
                      />
                    </div>
                    <InputField label="合約連結" value={createForm.合約連結} onChange={(v) => setCreateForm((f) => ({ ...f, 合約連結: v }))} className="col-span-2" />
                  </div>
                </section>

                <section>
                  <h3 className="mb-3 text-base font-bold text-amber-800">金額與成本</h3>
                  {createMasterCopyFromLabel ? (
                    <p className="mb-3 text-xs font-medium text-amber-800">複製時未帶入金額，請重新填寫。</p>
                  ) : null}
                  <div className="grid grid-cols-2 gap-x-4 gap-y-4">
                    <NumberField
                      label="專案總金額未稅"
                      value={createForm.專案總金額未稅}
                      onChange={(v) =>
                        setCreateForm((f) => ({
                          ...f,
                          專案總金額未稅: v,
                          專案營收: calc專案營收(v, f.專案成本, f.KOL費用未稅),
                        }))
                      }
                    />
                    <div>
                      <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-stone-500">專案營收</label>
                      <div className="w-full rounded-xl border border-stone-300 bg-stone-50 px-3 py-2.5 text-sm font-medium text-stone-600 tabular-nums">
                        {formatAmount(createForm.專案營收)}
                      </div>
                      <p className="mt-1 text-xs text-stone-500">{projectRevenueFormulaHint()}</p>
                    </div>
                    <NumberField
                      label="KOL費用未稅"
                      value={createForm.KOL費用未稅}
                      onChange={(v) =>
                        setCreateForm((f) => ({
                          ...f,
                          KOL費用未稅: v,
                          專案營收: calc專案營收(f.專案總金額未稅, f.專案成本, v),
                        }))
                      }
                    />
                    <div>
                      <NumberField
                        label="KOL應收額外成本（車馬費等）"
                        value={createForm.KOL應收額外成本}
                        onChange={(v) => setCreateForm((f) => ({ ...f, KOL應收額外成本: v }))}
                      />
                      <p className="mt-1 text-xs text-stone-500">{kolExtraCostHint()}</p>
                    </div>
                    <NumberField
                      label="專案額外成本"
                      value={createForm.專案成本}
                      onChange={(v) =>
                        setCreateForm((f) => ({
                          ...f,
                          專案成本: v,
                          專案營收: calc專案營收(f.專案總金額未稅, v, f.KOL費用未稅),
                        }))
                      }
                    />
                    {isPayoutModeB(createForm.專案類型) && createForm.KOL名稱.trim() ? (
                      <>
                        <Field label="自來件分潤%數（由 KOL 帶出）" value={createMasterSelectedPartner?.自來件分潤} />
                        <Field label="SDH開發件分潤%數（由 KOL 帶出）" value={createMasterSelectedPartner?.["SDH開發分件分潤"]} />
                      </>
                    ) : null}
                    <SelectField
                      label="專案費用類型"
                      value={createForm.專案費用類型}
                      onChange={(v) => setCreateForm((f) => ({ ...f, 專案費用類型: v }))}
                      options={[...new Set([...projectExpenseTypeOptions, createForm.專案費用類型].filter(Boolean))].sort((a, b) =>
                        a.localeCompare(b, "zh-TW")
                      )}
                      className="col-span-2"
                    />
                  </div>
                </section>

                <section>
                  <h3 className="mb-3 text-base font-bold text-amber-800">人員與分潤設定</h3>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-4">
                    <div>
                      <Field label="專案PM" value={createForm.執行管理員 || "—"} />
                      <p className="mt-1 text-xs text-stone-500">開立的人就是這個專案的專案PM，分潤 7.5%。</p>
                    </div>
                    <div>
                      <Field label="主管" value={createForm.直屬主管 || "尚未設定"} />
                      <p className="mt-1 text-xs text-stone-500">
                        {createForm.直屬主管.trim().toLowerCase() === createForm.執行管理員.trim().toLowerCase() && createForm.直屬主管.trim()
                          ? "開案的人自己就是主管，同時拿專案PM 7.5% 和主管 2.5%，一共 10%。每個主管開自己的案子都一樣。"
                          : "這位專案PM的主管，分潤 2.5%。帳號沒填直屬主管時，主管是 Andy。"}
                      </p>
                    </div>
                    <SearchableSelectField
                      label="KOL名稱"
                      value={createForm.KOL名稱}
                      onChange={(v) => setCreateForm((f) => ({ ...f, KOL名稱: v }))}
                      options={kolNameOptionsFromDb}
                      searchPlaceholder="搜尋 KOL…"
                      emptyHint="尚無合作夥伴資料時請先至「合作夥伴」新增 KOL"
                    />
                    <SimilarProjectNotice
                      id="create-similar-notice"
                      matches={createSimilarMatches}
                      acknowledged={createSimilarAck}
                      onAcknowledge={(on) => setCreateSimilarAckKey(on ? createSimilarKey : "")}
                    />
                  </div>
                </section>

                <section className="rounded-2xl border border-sky-200 bg-sky-50/60 p-4">
                  <h3 className="text-base font-bold text-sky-950">發票資訊</h3>
                  <p className="mt-1 mb-3 text-xs leading-relaxed text-stone-500">開立發票時會帶入這些欄位。品名會寫進發票明細；沒填就用專案名稱。</p>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-4">
                    <InputField label="廠商名稱（發票抬頭）" value={createForm.廠商名稱} onChange={(v) => setCreateForm((f) => ({ ...f, 廠商名稱: v }))} />
                    <InputField label="統一編號" value={createForm.統一編號} onChange={(v) => setCreateForm((f) => ({ ...f, 統一編號: v.replace(/\D/g, "").slice(0, 8) }))} />
                    <InputField label="收件人 Email" value={createForm.收件人Email} onChange={(v) => setCreateForm((f) => ({ ...f, 收件人Email: v }))} />
                    <InputField label="品名" value={createForm.發票品名} onChange={(v) => setCreateForm((f) => ({ ...f, 發票品名: v }))} />
                  </div>
                </section>

                <section>
                  <h3 className="mb-3 text-base font-bold text-amber-800">內容與備註</h3>
                  <div className="space-y-4">
                    <TextAreaField
                      label="專案內容"
                      value={createForm.專案內容}
                      onChange={(v) => setCreateForm((f) => ({ ...f, 專案內容: v }))}
                    />
                    <TextAreaField
                      label="備註"
                      hint="僅內部，老師看不到"
                      value={createForm.備註}
                      onChange={(v) => setCreateForm((f) => ({ ...f, 備註: v }))}
                    />
                    <TextAreaField
                      label="給老師的備註"
                      hint="會顯示在老師的 KOL 後台"
                      value={createForm.老師備註}
                      onChange={(v) => setCreateForm((f) => ({ ...f, 老師備註: v }))}
                    />
                  </div>
                </section>
              </div>

              <footer className="flex items-center justify-end gap-3 border-t border-stone-200/90 bg-stone-100/90 px-6 py-4">
                <button
                  type="button"
                  className="rounded-xl border border-stone-300 bg-stone-50 px-4 py-2.5 text-sm font-semibold text-stone-600 transition hover:bg-stone-100"
                  onClick={() => closeCreateMasterModal()}
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="rounded-xl bg-amber-500 px-5 py-2.5 text-sm font-bold text-slate-900 shadow-lg shadow-amber-200/30 transition hover:bg-amber-400 disabled:opacity-60"
                >
                  {creating ? "儲存中..." : createSimilarMatches.length > 0 && createSimilarAck ? "確認後建立" : createMasterCopyFromLabel ? "建立複製專案" : "儲存"}
                </button>
              </footer>
            </form>
          </div>
        </div>
      )}

      {/* 使用者設定 Modal（基本資料／重設密碼／可見欄位） */}
      {selectedUserForVisibility && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-stone-900/30 backdrop-blur-sm p-4">
          <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-stone-200/90 bg-white shadow-2xl ring-1 ring-stone-200/80">
            <header className="shrink-0 border-b border-stone-200/90 bg-stone-100/90 px-6 py-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 className="text-xl font-bold tracking-tight text-stone-900">使用者設定</h2>
                  <p className="mt-0.5 text-sm text-stone-500">
                    {selectedUserForVisibility.name} · {selectedUserForVisibility.email}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => openUserPreview(selectedUserForVisibility)}
                  className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-sm font-semibold text-amber-900 transition hover:bg-amber-100"
                >
                  {String(selectedUserForVisibility.role ?? "").trim() === "KOL" ? "老師視角" : "使用者視角"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedUserForVisibility(null);
                    setVisibilityError(null);
                    setEditUserError(null);
                    setResetPasswordNotice(null);
                  }}
                  className="rounded-xl border border-stone-300 bg-stone-50 px-4 py-2 text-sm font-semibold text-stone-600 transition hover:bg-amber-50 hover:text-amber-800"
                >
                  關閉
                </button>
                </div>
              </div>
              <div className="mt-4 flex flex-wrap gap-1 rounded-xl border border-stone-200 bg-white/80 p-1">
                {(
                  [
                    { key: "profile" as const, label: "基本資料" },
                    { key: "password" as const, label: "重設密碼" },
                    { key: "visibility" as const, label: "可見欄位" },
                  ] as const
                ).map(({ key, label }) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setUserSettingsTab(key);
                      setEditUserError(null);
                      setVisibilityError(null);
                      setResetPasswordNotice(null);
                    }}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                      userSettingsTab === key
                        ? "bg-amber-500 text-slate-900 shadow shadow-amber-200/40"
                        : "text-stone-500 hover:text-stone-900"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </header>
            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-6 py-5">
              {editUserError && userSettingsTab === "profile" && (
                <p className="rounded-lg bg-amber-100/90 px-3 py-2 text-sm font-medium text-amber-800">{editUserError}</p>
              )}
              {resetPasswordNotice && userSettingsTab === "password" && (
                <p
                  className={`rounded-lg px-3 py-2 text-sm font-medium ${
                    resetPasswordNotice.startsWith("密碼已")
                      ? "bg-emerald-50 text-emerald-900"
                      : "bg-amber-100/90 text-amber-800"
                  }`}
                >
                  {resetPasswordNotice}
                </p>
              )}
              {visibilityError && userSettingsTab === "visibility" && (
                <p className="rounded-lg bg-amber-100/90 px-3 py-2 text-sm font-medium text-amber-800">{visibilityError}</p>
              )}

              {userSettingsTab === "profile" && (
              <div className="rounded-xl border border-stone-200/90 bg-white/90 p-4">
                <h3 className="mb-3 text-sm font-semibold text-amber-800">基本資料</h3>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-xs font-medium text-stone-500">帳號 (Email)</label>
                    <p className="rounded-lg border border-stone-200/90 bg-stone-50/80 px-3 py-2 text-sm text-stone-500">{selectedUserForVisibility.email}</p>
                  </div>
                  <InputField label="姓名" value={editUserForm.name} onChange={(v) => setEditUserForm((f) => ({ ...f, name: v }))} />
                  <SelectField
                    className="relative z-[25]"
                    label="角色"
                    value={displayRoles.includes(editUserForm.role) ? editUserForm.role : (displayRoles[0] ?? "")}
                    onChange={(v) => setEditUserForm((f) => ({ ...f, role: v }))}
                    options={[...displayRoles]}
                  />
                  <div>
                    <InputField label="部門（選填）" value={editUserForm.dept} onChange={(v) => setEditUserForm((f) => ({ ...f, dept: v }))} />
                    <p className="mt-1 text-xs leading-relaxed text-stone-500">內部備註用，可留空；職位請改「角色」。</p>
                  </div>
                  {editUserForm.role === "KOL" ? (
                    <div className="sm:col-span-2">
                      <SearchableSelectField
                        label="責任範圍：綁定合作夥伴 (PartnerID)"
                        value={kolScopeButtonLabel(editUserForm.scope, kolPartnerScopeOptions)}
                        onChange={(v) =>
                          setEditUserForm((f) => ({ ...f, scope: v ? parseKolPartnerOptionToScope(v) : "" }))
                        }
                        options={kolPartnerScopeOptions}
                        searchPlaceholder="搜尋編號或 KOL 名稱…"
                        emptyHint="尚無合作夥伴時請先到「合作夥伴」新增 KOL"
                      />
                      <p className="mt-1 text-xs leading-relaxed text-stone-500">
                        選填：選取後寫入 PartnerID。可不選，改以 Email 對應合作夥伴。
                      </p>
                    </div>
                  ) : (
                    <div className="sm:col-span-2">
                      <InputField label="責任範圍 (scope)" value={editUserForm.scope} onChange={(v) => setEditUserForm((f) => ({ ...f, scope: v }))} />
                      <p className="mt-1 text-xs leading-relaxed text-stone-500">經紀人常見：主管、* 或留空。</p>
                    </div>
                  )}
                  {editUserForm.role !== "KOL" ? (
                    <div className="sm:col-span-2">
                      <SearchableSelectField
                        label="直屬主管"
                        value={editUserForm.直屬主管}
                        onChange={(v) => setEditUserForm((f) => ({ ...f, 直屬主管: v }))}
                        options={employeeUserNames.filter((name) => name !== editUserForm.name.trim())}
                        searchPlaceholder="搜尋員工…"
                        emptyHint="沒填的話，這個人新開的專案主管是 Andy"
                      />
                      <p className="mt-1 text-xs leading-relaxed text-stone-500">可以不填。沒填的人，之後新開的專案主管是 Andy，分潤 2.5%。主管自己開的案子，會同時拿專案PM 7.5% 和主管 2.5%，一共 10%。已開的專案不會改。</p>
                    </div>
                  ) : null}
                </div>
                <div className="mt-3 flex items-center justify-end gap-3">
                  {profileSavedHint ? <p className="text-sm font-semibold text-emerald-700">{profileSavedHint}</p> : null}
                  <button
                    type="button"
                    disabled={savingUser}
                    onClick={async () => {
                      setEditUserError(null);
                      if (!editUserForm.name.trim()) {
                        setEditUserError("姓名為必填");
                        return;
                      }
                      const role = displayRoles.includes(editUserForm.role) ? editUserForm.role : (displayRoles[0] ?? "");
                      if (!role) {
                        setEditUserError("請選擇角色");
                        return;
                      }
                      setSavingUser(true);
                      try {
                        const res = await fetch("/api/users", {
                          method: "PATCH",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            email: selectedUserForVisibility.email,
                            name: editUserForm.name.trim(),
                            role,
                            dept: editUserForm.dept.trim() || undefined,
                            scope: editUserForm.scope.trim() || undefined,
                            直屬主管: editUserForm.直屬主管.trim(),
                          }),
                        });
                        const data = (await safeResJson(res)) as { ok?: boolean; error?: string; user?: User };
                        if (!res.ok || !data.ok) {
                          setEditUserError(data.error ?? "儲存失敗");
                          setSavingUser(false);
                          return;
                        }
                        setUsers((prev) => prev.map((u) => (u.email === selectedUserForVisibility.email ? data.user! : u)));
                        setSelectedUserForVisibility(data.user!);
                        setProfileSavedHint("已儲存");
                        setSavingUser(false);
                      } catch (err) {
                        setEditUserError(err instanceof Error ? err.message : "儲存失敗");
                        setSavingUser(false);
                      }
                    }}
                    className="rounded-lg bg-amber-100/90 px-4 py-2 text-sm font-bold text-amber-800 transition hover:bg-amber-200/60 disabled:opacity-60"
                  >
                    {savingUser ? "儲存中..." : "儲存基本資料"}
                  </button>
                </div>
              </div>
              )}

              {userSettingsTab === "password" && (
              <div className="rounded-xl border border-amber-200/80 bg-amber-50/40 p-4">
                <h3 className="mb-1 text-sm font-semibold text-amber-900">重設登入密碼</h3>
                <p className="mb-4 text-xs leading-relaxed text-stone-600">
                  管理員可直接為同事設定新密碼，不需舊密碼。重設後請口頭或私訊通知對方；密碼至少 6 個字元。
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <InputField
                    label="新密碼"
                    type="password"
                    value={resetPasswordForm.password}
                    onChange={(v) => setResetPasswordForm((f) => ({ ...f, password: v }))}
                  />
                  <InputField
                    label="再次輸入新密碼"
                    type="password"
                    value={resetPasswordForm.confirm}
                    onChange={(v) => setResetPasswordForm((f) => ({ ...f, confirm: v }))}
                  />
                </div>
                <div className="mt-4 flex justify-end">
                  <button
                    type="button"
                    disabled={savingResetPassword}
                    onClick={async () => {
                      setResetPasswordNotice(null);
                      const pwd = resetPasswordForm.password.trim();
                      const confirm = resetPasswordForm.confirm.trim();
                      if (!pwd || !confirm) {
                        setResetPasswordNotice("請填寫新密碼與確認密碼");
                        return;
                      }
                      if (pwd.length < 6) {
                        setResetPasswordNotice("新密碼至少需要 6 個字元");
                        return;
                      }
                      if (pwd !== confirm) {
                        setResetPasswordNotice("兩次輸入的密碼不一致");
                        return;
                      }
                      setSavingResetPassword(true);
                      try {
                        const res = await fetch("/api/users/reset-password", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            email: selectedUserForVisibility.email,
                            newPassword: pwd,
                          }),
                        });
                        const data = (await safeResJson(res)) as { ok?: boolean; error?: string; message?: string };
                        if (!res.ok || !data.ok) {
                          setResetPasswordNotice(data.error ?? "重設失敗");
                          return;
                        }
                        setResetPasswordForm({ password: "", confirm: "" });
                        setResetPasswordNotice(data.message ?? "密碼已重設，請通知使用者以新密碼登入。");
                      } catch (err) {
                        setResetPasswordNotice(err instanceof Error ? err.message : "重設失敗");
                      } finally {
                        setSavingResetPassword(false);
                      }
                    }}
                    className="rounded-lg bg-amber-500 px-4 py-2 text-sm font-bold text-slate-900 shadow shadow-amber-200/30 transition hover:bg-amber-400 disabled:opacity-60"
                  >
                    {savingResetPassword ? "重設中…" : "重設密碼"}
                  </button>
                </div>
              </div>
              )}

              {userSettingsTab === "visibility" && (
              <>
              <div>
                <h3 className="text-sm font-semibold text-amber-800">可見欄位</h3>
                <p className="mt-1 text-sm text-stone-500">勾選此使用者可看到的 Table 與欄位。未勾選的欄位（如專案分潤、專案額外成本）將不顯示。未設定時依角色預設顯示。</p>
              </div>
              <div className="space-y-4">
                {TABLE_KEYS.map((tableKey) => {
                  const cols = TABLE_COLUMNS[tableKey] ?? [];
                  const isTableChecked = visibilityTables.includes(tableKey);
                  const selectedCols = visibilityColumns[tableKey] ?? [];
                  const hasAllCols = selectedCols.includes("*") || (isTableChecked && selectedCols.length === 0);
                  return (
                    <div key={tableKey} className="rounded-xl border border-stone-200/90 bg-white/90 p-4">
                      <label className="mb-3 flex cursor-pointer items-center gap-3">
                        <input
                          type="checkbox"
                          checked={isTableChecked}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setVisibilityTables((prev) =>
                              checked ? [...prev, tableKey] : prev.filter((t) => t !== tableKey)
                            );
                            if (!checked) {
                              setVisibilityColumns((prev) => {
                                const next = { ...prev };
                                delete next[tableKey];
                                return next;
                              });
                            }
                          }}
                          className="h-4 w-4 rounded border-stone-300 bg-stone-50 text-amber-500 focus:ring-amber-500/50"
                        />
                        <span className="font-semibold text-stone-900">{TABLE_LABELS[tableKey] ?? tableKey}</span>
                      </label>
                      {isTableChecked && (
                        <div className="ml-7 mt-3 space-y-2 border-l-2 border-stone-200/90 pl-4">
                          <p className="text-xs font-medium uppercase tracking-wide text-stone-500">可見欄位</p>
                          {cols.map(({ key, label }) => {
                            const colChecked =
                              hasAllCols || selectedCols.includes("*") || selectedCols.includes(key);
                            return (
                              <label key={key} className="flex cursor-pointer items-center gap-2">
                                <input
                                  type="checkbox"
                                  checked={colChecked}
                                  onChange={(e) => {
                                    const checked = e.target.checked;
                                    setVisibilityColumns((prev) => {
                                      const list = prev[tableKey] ?? ["*"];
                                      const isAll = list.includes("*");
                                      const current = isAll ? cols.map((c) => c.key) : list;
                                      const newList = checked
                                        ? [...current.filter((c) => c !== key), key]
                                        : current.filter((c) => c !== key);
                                      if (newList.length === cols.length) return { ...prev, [tableKey]: ["*"] };
                                      if (newList.length === 0) return { ...prev, [tableKey]: ["*"] };
                                      return { ...prev, [tableKey]: newList };
                                    });
                                  }}
                                  className="h-3.5 w-3.5 rounded border-stone-300 bg-stone-50 text-amber-500 focus:ring-amber-500/50"
                                />
                                <span className="text-sm text-stone-600">{label}</span>
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              </>
              )}
            </div>
            <footer className="shrink-0 flex items-center justify-end gap-3 border-t border-stone-200/90 bg-stone-100/90 px-6 py-4">
              <button
                type="button"
                onClick={() => {
                  setSelectedUserForVisibility(null);
                  setVisibilityError(null);
                  setEditUserError(null);
                  setResetPasswordNotice(null);
                }}
                className="rounded-xl border border-stone-300 bg-stone-50 px-4 py-2.5 text-sm font-semibold text-stone-600 transition hover:bg-stone-100"
              >
                關閉
              </button>
              {userSettingsTab === "visibility" && (
              <button
                type="button"
                disabled={savingVisibility}
                onClick={async () => {
                  setVisibilityError(null);
                  setSavingVisibility(true);
                  try {
                    const res = await fetch("/api/user-visibility", {
                      method: "PUT",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        user_email: selectedUserForVisibility!.email,
                        tables: visibilityTables,
                        columns: visibilityTables.reduce(
                          (acc, t) => {
                            acc[t] = visibilityColumns[t]?.length ? visibilityColumns[t] : ["*"];
                            return acc;
                          },
                          {} as Record<string, string[]>
                        ),
                        overview_kpis: null,
                      }),
                    });
                    const data = (await safeResJson(res)) as { ok?: boolean; error?: string };
                    if (!res.ok || !data.ok) {
                      setVisibilityError(data.error ?? "儲存失敗");
                      setSavingVisibility(false);
                      return;
                    }
                    setSavingVisibility(false);
                    setSelectedUserForVisibility(null);
                  } catch (err) {
                    setVisibilityError(err instanceof Error ? err.message : "儲存失敗");
                    setSavingVisibility(false);
                  }
                }}
                className="rounded-xl bg-amber-500 px-5 py-2.5 text-sm font-bold text-slate-900 shadow-lg shadow-amber-200/30 transition hover:bg-amber-400 disabled:opacity-60"
              >
                {savingVisibility ? "儲存中..." : "儲存可見範圍"}
              </button>
              )}
            </footer>
          </div>
        </div>
      )}

      {/* 大總表詳情：在大總表裡是右欄本身；其他分頁仍用原本的側欄 */}
      {selectedMaster && (
        <>
        {(() => {
          const panel = (
          <div
            className={
              activeSection === "master"
                ? "flex h-[calc(100vh-16rem)] min-h-[28rem] w-full flex-col overflow-hidden rounded-2xl border border-stone-200 bg-white"
                : "flex h-full w-full max-w-xl flex-col border-l border-stone-200/90 bg-white shadow-2xl ring-1 ring-stone-200/80"
            }
          >
            <header className="border-b border-amber-100/80 bg-gradient-to-br from-amber-50/90 via-white to-emerald-50/40 px-5 py-4">
              <h2 className="break-words text-base font-semibold tracking-tight text-stone-900">
                {selectedMaster.專案名稱 ?? selectedMaster.專案ID}
              </h2>
              <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm leading-relaxed text-stone-600">
                {(() => {
                  const kol = String(selectedMaster.KOL名稱 ?? "").trim();
                  const vendor = String(selectedMaster.廠商名稱 ?? "").trim();
                  const client = kol || vendor;
                  const pm = String(selectedMaster.執行管理員 ?? "").trim();
                  const status = String(selectedMaster.專案狀態 || "未設定").trim();
                  const closedish = /結案|完成|取消/.test(status);
                  return (
                    <>
                      <span
                        className={
                          client
                            ? "rounded-full px-2 py-0.5 text-[12px] font-bold"
                            : "font-medium text-stone-500"
                        }
                        style={
                          client
                            ? { color: "#1F7A9A", backgroundColor: "#E6F5FA" }
                            : undefined
                        }
                      >
                        {client ? `這是${client}的案子` : "這筆案子"}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                          closedish
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-amber-100 text-amber-900"
                        }`}
                      >
                        {status}
                      </span>
                      {pm ? <span className="text-stone-500">{pm}負責</span> : null}
                    </>
                  );
                })()}
                <span className="text-xs text-stone-400">{selectedMaster.專案ID}</span>
              </p>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                {activeSection === "master" ? (
                  <div className="inline-flex h-8 items-center rounded-full border border-emerald-200/80 bg-emerald-50/80 p-0.5">
                    <button
                      type="button"
                      onClick={() => setMasterDetailPane("project")}
                      className={`h-7 rounded-full px-3 text-xs font-semibold transition ${
                        masterDetailPane === "project"
                          ? "bg-emerald-800 text-white shadow-sm"
                          : "text-emerald-900/70 hover:text-emerald-950"
                      }`}
                    >
                      專案
                    </button>
                    <button
                      type="button"
                      onClick={() => setMasterDetailPane("tasks")}
                      className={`h-7 rounded-full px-3 text-xs font-semibold transition ${
                        masterDetailPane === "tasks"
                          ? "bg-teal-700 text-white shadow-sm"
                          : "text-teal-900/70 hover:text-teal-950"
                      }`}
                    >
                      任務{" "}
                      {
                        tasks.filter(
                          (t) =>
                            String(t.專案ID ?? "").trim().toLowerCase() ===
                              String(selectedMaster.專案ID ?? "").trim().toLowerCase() && !t.任務完成
                        ).length
                      }
                    </button>
                  </div>
                ) : (
                  <span />
                )}
              <div className="flex flex-wrap items-center gap-1.5">
                {me?.role === "董事長" && (
                  <button
                    type="button"
                    onClick={() => {
                      setSaveMasterError(null);
                      setShowDeleteMasterConfirm(true);
                    }}
                    className="inline-flex h-8 items-center rounded-full border border-red-200 bg-red-50 px-3 text-xs font-medium text-red-800 transition hover:bg-red-100"
                  >
                    刪除
                  </button>
                )}
                {canMutate && (
                  <button
                    type="button"
                    onClick={() => openCreateMasterFromCopy(selectedMaster)}
                    className="inline-flex h-8 items-center rounded-full border border-amber-200 bg-amber-50 px-3 text-xs font-medium text-amber-900 transition hover:bg-amber-100"
                    title="複製為新專案草稿（金額不帶入）"
                  >
                    複製
                  </button>
                )}
                {me?.role && me.role !== "KOL" && isInvoiceEInvoiceLive() ? (
                  <Link
                    href={`/invoice?project=${encodeURIComponent(String(selectedMaster.專案ID ?? ""))}`}
                    className="inline-flex h-8 items-center rounded-full border border-sky-200 bg-sky-50 px-3 text-xs font-medium text-sky-900 transition hover:bg-sky-100"
                  >
                    開立發票
                  </Link>
                ) : null}
                <button
                  type="button"
                  onClick={() => {
                    if (!isEditingMaster) {
                      setMasterDetailPane("project");
                      setIsEditingMaster(true);
                      setEditSimilarAckKey("");
                      setSaveMasterError(null);
                      void refreshDashboardData(["partners"]);
                      return;
                    }
                    // 取消編輯 → 還原為目前 selectedMaster 的值
                    setIsEditingMaster(false);
                    setSaveMasterError(null);
                    setEditMasterForm({
                      專案名稱: selectedMaster.專案名稱 ?? "",
                      專案類型: selectedMaster.專案類型 ?? "",
                      專案狀態: selectedMaster.專案狀態 ?? "",
                      長期案: Boolean(selectedMaster.長期案),
                      母專案ID: selectedMaster.母專案ID ?? "",
                      合約連結: selectedMaster.合約連結 ?? "",
                      狀態確認日期: normalizeDateForInput(selectedMaster.狀態確認日期),
                      開案日期: normalizeDateForInput(selectedMaster.開案日期),
                      廠商預計付款日: normalizeDateForInput(selectedMaster.廠商預計付款日),
                      專案資料夾: selectedMaster.專案資料夾 ?? "",
                      專案總金額未稅: selectedMaster.專案總金額未稅 ?? "",
                      專案成本: selectedMaster.專案成本 ?? "",
                      KOL費用未稅: selectedMaster.KOL費用未稅 ?? "",
                      KOL應收額外成本: selectedMaster.KOL應收額外成本 ?? "",
                      專案營收: calc專案營收(
                        selectedMaster.專案總金額未稅 ?? "",
                        selectedMaster.專案成本 ?? "",
                        selectedMaster.KOL費用未稅 ?? ""
                      ),
                      專案費用類型: selectedMaster.專案費用類型 ?? "",
                      KOL名稱: selectedMaster.KOL名稱 ?? "",
                      經紀人: selectedMaster.經紀人 ?? "",
                      主管: selectedMaster.主管 ?? "",
                      KOL開發者: selectedMaster.KOL開發者 ?? "",
                      廠商名稱: selectedMaster.廠商名稱 ?? "",
                      統一編號: selectedMaster.統一編號 ?? "",
                      收件人Email: selectedMaster.收件人Email ?? "",
                      發票品名: selectedMaster.發票品名 ?? "",
                      專案BDPM: selectedMaster.專案BDPM ?? "",
                      專案BDPM分潤成數: selectedMaster.專案BDPM分潤成數 ?? "",
                      專案引薦人: selectedMaster.專案引薦人 ?? "",
                      專案引薦人分潤成數: selectedMaster.專案引薦人分潤成數 ?? "",
                      專案開發人: selectedMaster.專案開發人 ?? "",
                      專案開發人分潤成數: selectedMaster.專案開發人分潤成數 ?? "",
                      專案管理員: selectedMaster.專案管理員 ?? "",
                      專案管理員分潤成數: selectedMaster.專案管理員分潤成數 ?? "",
                      執行管理員: selectedMaster.執行管理員 ?? "",
                      執行管理員分潤成數: selectedMaster.執行管理員分潤成數 ?? "",
                      直屬主管: selectedMaster.直屬主管 ?? "",
                      直屬主管分潤成數: selectedMaster.直屬主管分潤成數 ?? "",
                      專案內容: selectedMaster.專案內容 ?? "",
                      備註: selectedMaster.備註 ?? "",
                      老師備註: selectedMaster.老師備註 ?? "",
                    });
                  }}
                  className="inline-flex h-8 items-center rounded-full border border-stone-200 bg-white px-3 text-xs font-medium text-stone-700 transition hover:border-amber-200 hover:bg-amber-50 hover:text-amber-900"
                >
                  {isEditingMaster ? "取消編輯" : "編輯"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedMaster(null);
                    setIsEditingMaster(false);
                    setSaveMasterError(null);
                    setShowDeleteMasterConfirm(false);
                    setPendingDeleteMasterTaskTemplate(null);
                  }}
                  className="inline-flex h-8 items-center rounded-full border border-transparent px-3 text-xs font-medium text-stone-500 transition hover:bg-stone-100 hover:text-stone-800"
                >
                  關閉
                </button>
              </div>
              </div>
            </header>

            <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
              {activeSection === "master" && masterDetailPane === "tasks" ? (
                renderMasterSideTasks()
              ) : (
              <>
              {saveMasterError && (
                <p className="rounded-lg bg-amber-100/90 px-3 py-2 text-sm font-medium text-amber-800">{saveMasterError}</p>
              )}

              {(() => {
                const pid = String(selectedMaster.專案ID ?? "").trim();
                const invoiceSummary = invoiceSummaryByProjectId.get(pid);
                return (
                  <MasterProjectProgress
                    專案狀態={isEditingMaster ? editMasterForm.專案狀態 : selectedMaster.專案狀態}
                    開案日期={isEditingMaster ? editMasterForm.開案日期 : selectedMaster.開案日期}
                    invoiceSummary={invoiceSummary ?? null}
                  />
                );
              })()}

              {isEditingMaster && (
                <div className="flex items-center justify-end">
                  <button
                    type="button"
                    disabled={savingMaster}
                    onClick={async () => {
                      setSaveMasterError(null);
                      if (editSimilarMatches.length > 0 && !editSimilarAck) {
                        setSaveMasterError("這位老師已有名稱相近的專案。請在 KOL 名稱下方勾選確認後再儲存。");
                        document.getElementById("edit-similar-notice")?.scrollIntoView({ behavior: "smooth", block: "center" });
                        return;
                      }
                      setSavingMaster(true);
                      try {
                        const res = await fetch("/api/master", {
                          method: "PATCH",
                          headers: { "Content-Type": "application/json" },
                          cache: "no-store",
                          body: JSON.stringify({
                            id: selectedMaster.id,
                            ...(() => {
                              const { 專案BDPM分潤成數, 專案引薦人分潤成數, 專案開發人分潤成數, 專案管理員分潤成數, 執行管理員分潤成數, ...rest } = editMasterForm;
                              return {
                                ...rest,
                                專案營收: calc專案營收(
                                  editMasterForm.專案總金額未稅,
                                  editMasterForm.專案成本,
                                  editMasterForm.KOL費用未稅
                                ),
                                confirmSimilarName: editSimilarAck,
                              };
                            })(),
                          }),
                        });
                        const data = (await safeResJson(res)) as { ok?: boolean; error?: string; code?: string; master?: MasterRow };
                        if (!res.ok || !data.ok || !data.master) {
                          setSaveMasterError(
                            data.code === "similar_project"
                              ? (data.error ?? "已有名稱很接近的專案，請確認後再儲存")
                              : (data.error ?? "更新失敗")
                          );
                          if (data.code === "similar_project") setEditSimilarAckKey("");
                          setSavingMaster(false);
                          return;
                        }
                        setMasterList((prev) => prev.map((r) => (r.id === data.master!.id ? data.master! : r)));
                        setSelectedMaster(data.master);
                        if (masterEditLogsOpen) await fetchMasterEditLogs(data.master.專案ID);
                        else setMasterEditLogsLoadedFor("");
                        await refreshDashboardData(["master", "payout", "finance"]);
                        setIsEditingMaster(false);
                        setSavingMaster(false);
                      } catch (err) {
                        setSaveMasterError(err instanceof Error ? err.message : "更新失敗");
                        setSavingMaster(false);
                      }
                    }}
                    className="rounded-xl bg-amber-500 px-4 py-2.5 text-sm font-bold text-slate-900 shadow-lg shadow-amber-200/30 transition hover:bg-amber-400 disabled:opacity-60"
                  >
                    {savingMaster ? "儲存中..." : editSimilarMatches.length > 0 && editSimilarAck ? "確認後儲存" : "儲存變更"}
                  </button>
                </div>
              )}

              <section>
                <h3 className="mb-3 text-base font-bold text-amber-800">基本資料</h3>
                <div className="grid grid-cols-2 gap-x-4 gap-y-3">
                  <Field label="專案ID" value={selectedMaster.專案ID} />
                  {isEditingMaster ? (
                    <InputField label="專案名稱" value={editMasterForm.專案名稱} onChange={(v) => setEditMasterForm((f) => ({ ...f, 專案名稱: v }))} />
                  ) : (
                    <Field label="專案名稱" value={selectedMaster.專案名稱} />
                  )}
                  {isEditingMaster ? (
                    <SelectField
                      label="專案類型"
                      value={editMasterForm.專案類型}
                      onChange={(v) =>
                        setEditMasterForm((f) => ({
                          ...f,
                          專案類型: v,
                          專案營收: calc專案營收(f.專案總金額未稅, f.專案成本, f.KOL費用未稅),
                        }))
                      }
                      options={[...new Set([...projectTypesOptions, editMasterForm.專案類型].filter(Boolean))]}
                    />
                  ) : (
                    <Field label="專案類型" value={selectedMaster.專案類型} />
                  )}
                  {isEditingMaster ? (
                    <SelectField
                      label="專案狀態"
                      value={editMasterForm.專案狀態}
                      onChange={(v) => setEditMasterForm((f) => ({ ...f, 專案狀態: v }))}
                      options={[...new Set([...projectStatusOptions, editMasterForm.專案狀態].filter(Boolean))]}
                    />
                  ) : (
                    <Field label="專案狀態" value={selectedMaster.專案狀態} />
                  )}
                  {isEditingMaster ? (
                    <div className="rounded-xl border border-stone-300 bg-stone-50 px-3 py-2.5">
                      <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium text-stone-700">
                        <input
                          type="checkbox"
                          checked={editMasterForm.長期案}
                          onChange={(e) => setEditMasterForm((f) => ({ ...f, 長期案: e.target.checked }))}
                          className="h-4 w-4 rounded border-stone-300 text-amber-500 focus:ring-amber-500/40"
                        />
                        長期案（定期請款）
                      </label>
                    </div>
                  ) : (
                    <Field label="長期案" value={selectedMaster.長期案 ? "是" : "否"} />
                  )}
                  {isEditingMaster ? (
                    <DateField label="開案日期" value={editMasterForm.開案日期} onChange={(v) => setEditMasterForm((f) => ({ ...f, 開案日期: v }))} />
                  ) : (
                    <Field label="開案日期" value={selectedMaster.開案日期} />
                  )}
                  {isEditingMaster ? (
                    <div>
                      <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500">狀態確認日期</p>
                      <p className="text-sm font-medium text-stone-700">
                        {new Date().toISOString().slice(0, 10)}
                      </p>
                      <p className="mt-0.5 text-xs text-stone-400">儲存時自動更新為今日</p>
                    </div>
                  ) : (
                    <Field label="狀態確認日期" value={selectedMaster.狀態確認日期} />
                  )}
                  {isEditingMaster ? (
                    <DateField
                      label="廠商預計付款日"
                      value={editMasterForm.廠商預計付款日}
                      onChange={(v) => setEditMasterForm((f) => ({ ...f, 廠商預計付款日: v }))}
                    />
                  ) : (
                    <Field label="廠商預計付款日" value={selectedMaster.廠商預計付款日} />
                  )}
                  {isEditingMaster ? (
                    <InputField label="專案資料夾" value={editMasterForm.專案資料夾} onChange={(v) => setEditMasterForm((f) => ({ ...f, 專案資料夾: v }))} className="col-span-2" />
                  ) : (
                    <div className="col-span-2">
                      <Field label="專案資料夾" value={selectedMaster.專案資料夾} />
                    </div>
                  )}
                  {isEditingMaster ? (
                    <div className="col-span-2">
                      <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-stone-500">
                        母專案（子專案選填）
                      </label>
                      <InvoiceProjectSearchSelect
                        value={editMasterForm.母專案ID}
                        options={invoiceProjectOptions.filter(
                          (opt) => opt.id !== String(selectedMaster.專案ID ?? "").trim()
                        )}
                        onChange={(projectId) => setEditMasterForm((f) => ({ ...f, 母專案ID: projectId }))}
                        placeholder="搜尋母專案名稱…"
                        clearLabel="無母專案（獨立專案）"
                        inputClassName="w-full rounded-xl border border-stone-300 bg-stone-50 px-3 py-2.5 text-sm font-medium text-stone-900 placeholder:text-stone-400 focus:border-amber-400/70 focus:outline-none focus:ring-2 focus:ring-amber-500/20"
                      />
                    </div>
                  ) : (
                    <div className="col-span-2">
                      <Field
                        label="母專案"
                        value={(() => {
                          const pid = String(selectedMaster.母專案ID ?? "").trim();
                          if (!pid) return "";
                          const parent = invoiceProjectOptions.find((o) => o.id === pid);
                          return parent?.name ? `${parent.name}（${pid}）` : pid;
                        })()}
                      />
                    </div>
                  )}
                  {isEditingMaster ? (
                    <InputField label="合約連結" value={editMasterForm.合約連結} onChange={(v) => setEditMasterForm((f) => ({ ...f, 合約連結: v }))} className="col-span-2" />
                  ) : (
                    <div className="col-span-2">
                      <Field label="合約連結" value={selectedMaster.合約連結} />
                    </div>
                  )}
                </div>
              </section>

              {(() => {
                const pid = String(selectedMaster.專案ID ?? "").trim();
                const invoiceSummary = invoiceSummaryByProjectId.get(pid);
                const projectInvoices = invoiceSummary?.rows ?? [];
                if (!canViewMasterInvoiceSummary) return null;
                return (
                  <div className="rounded-lg border border-emerald-100 bg-white/90 p-3">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-bold uppercase tracking-wider text-emerald-800">此專案發票</h3>
                      {invoiceSummary && invoiceSummary.count > 0 && (
                        <p className="text-xs text-stone-500">
                          共 {invoiceSummary.count} 張，含稅合計 {formatAmount(String(Math.round(invoiceSummary.totalAmount)))}，
                          已收 {formatAmount(String(Math.round(invoiceSummary.paidAmount)))}，
                          未收 {formatAmount(String(Math.round(invoiceSummary.unpaidAmount)))}
                        </p>
                      )}
                    </div>
                    {projectInvoices.length === 0 ? (
                      <p className="rounded-lg bg-stone-50 px-3 py-3 text-sm text-stone-500">
                        尚無對應發票。可到「財務 / 發票清冊」將發票的對應專案設為此專案ID。
                      </p>
                    ) : (
                      <div className="max-w-full overflow-x-auto rounded-lg border border-stone-200/90">
                        <table className="min-w-full divide-y divide-stone-200 text-xs">
                          <thead className="bg-emerald-50">
                            <tr>
                              <th className="whitespace-nowrap px-3 py-2 text-left font-semibold text-stone-600">發票號碼</th>
                              <th className="whitespace-nowrap px-3 py-2 text-left font-semibold text-stone-600">光貿狀態</th>
                              <th className="whitespace-nowrap px-3 py-2 text-left font-semibold text-stone-600">發票日期</th>
                              <th className="whitespace-nowrap px-3 py-2 text-left font-semibold text-stone-600">收款對象</th>
                              <th className="whitespace-nowrap px-3 py-2 text-right font-semibold text-stone-600">含稅金額</th>
                              <th className="whitespace-nowrap px-3 py-2 text-left font-semibold text-stone-600">預計付款日</th>
                              <th className="whitespace-nowrap px-3 py-2 text-left font-semibold text-stone-600">付款日期</th>
                              <th className="min-w-[10rem] px-3 py-2 text-left font-semibold text-stone-600">備註</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-stone-100 bg-white">
                            {projectInvoices.map((invoice, idx) => (
                              <tr key={invoice.id ?? `${pid}-invoice-${idx}`} className="hover:bg-emerald-50/50">
                                <td className="whitespace-nowrap px-3 py-2 font-medium text-stone-800">{invoice.發票號碼 || "—"}</td>
                                <td className="whitespace-nowrap px-3 py-2 text-stone-600">
                                  {invoiceIsVoided(invoice)
                                    ? String(invoice.光貿上傳狀態 ?? "").trim() || "已作廢"
                                    : String(invoice.光貿上傳狀態 ?? "").trim() || "—"}
                                </td>
                                <td className="whitespace-nowrap px-3 py-2 text-stone-600">{invoice.發票日期 || "—"}</td>
                                <td className="whitespace-nowrap px-3 py-2 text-stone-600">{invoice.收款對象 || "—"}</td>
                                <td className="whitespace-nowrap px-3 py-2 text-right font-semibold tabular-nums text-stone-800">
                                  {formatAmount(invoice.發票金額含稅)}
                                </td>
                                <td className="whitespace-nowrap px-3 py-2 text-stone-600">{invoice.廠商預計付款日 || "—"}</td>
                                <td className="whitespace-nowrap px-3 py-2 text-stone-600">
                                  {invoice.廠商付款日期 ? (
                                    <span className="rounded-full bg-emerald-100 px-2 py-0.5 font-semibold text-emerald-800">
                                      {invoice.廠商付款日期}
                                    </span>
                                  ) : (
                                    <span className="rounded-full bg-orange-100 px-2 py-0.5 font-semibold text-orange-800">未收</span>
                                  )}
                                </td>
                                <td className="max-w-[16rem] px-3 py-2 text-stone-600">
                                  <span className="line-clamp-2 break-words">{invoice.備註 || "—"}</span>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                    {showHiddenMasterBlocks && projectInvoices.length > 0 && (
                      <div className="mt-3">
                        <PaymentCollectionLink 專案ID={pid} hasInvoices compact />
                      </div>
                    )}
                  </div>
                );
              })()}

              {(selectedMaster.長期案 || isEditingMaster) && (
                <section>
                  <h3 className="mb-3 text-base font-bold text-amber-800">長期案排程任務</h3>
                  <p className="mb-3 text-xs text-stone-500">
                    長期案用於定期請款追蹤：系統會在指定日期（提前 N 天）自動建立任務提醒開立發票。
                    分潤仍須等發票入帳後才會產生，與一般專案相同。
                  </p>
                  {!selectedMaster.長期案 && (
                    <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm font-medium text-amber-800">請先將此專案儲存為「長期案」，再設定固定排程任務。</p>
                  )}
                  {masterTaskTemplatesError && (
                    <p className="mb-3 rounded-lg bg-amber-100/90 px-3 py-2 text-sm font-medium text-amber-800">{masterTaskTemplatesError}</p>
                  )}
                  {selectedMaster.長期案 && (
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <button
                          type="button"
                          disabled={masterTaskTemplatesRunning}
                          onClick={() => void runMasterTaskTemplatesNow()}
                          className="rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-sm font-semibold text-stone-700 transition hover:bg-stone-50 disabled:opacity-60"
                        >
                          {masterTaskTemplatesRunning ? "執行中…" : "立即執行排程"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowCreateMasterTaskTemplateForm((v) => !v)}
                          className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-sm font-semibold text-amber-800 transition hover:bg-amber-100"
                        >
                          {showCreateMasterTaskTemplateForm ? "收合新增區" : "新增排程模板"}
                        </button>
                      </div>
                      {showCreateMasterTaskTemplateForm && (
                        <div className="grid grid-cols-2 gap-3 rounded-xl border border-stone-200 bg-stone-50 p-3">
                          <InputField
                            label="任務名稱"
                            value={newMasterTaskTemplateForm.任務名稱}
                            onChange={(v) => setNewMasterTaskTemplateForm((f) => ({ ...f, 任務名稱: v }))}
                          />
                          <SelectField
                            label="負責人（可選）"
                            value={newMasterTaskTemplateForm.負責人}
                            onChange={(v) => setNewMasterTaskTemplateForm((f) => ({ ...f, 負責人: v }))}
                            options={[...new Set(["", ...employeeUserNames])]}
                          />
                          <div className="grid grid-cols-2 gap-2">
                            <NumberField
                              label="每月幾號"
                              value={newMasterTaskTemplateForm.每月幾號}
                              onChange={(v) => setNewMasterTaskTemplateForm((f) => ({ ...f, 每月幾號: v || "1" }))}
                            />
                            <NumberField
                              label="提前天數"
                              value={newMasterTaskTemplateForm.提前天數}
                              onChange={(v) => setNewMasterTaskTemplateForm((f) => ({ ...f, 提前天數: v || "0" }))}
                            />
                          </div>
                          <div className="col-span-2">
                            <TextAreaField
                              label="備註（建立任務時帶入）"
                              value={newMasterTaskTemplateForm.備註}
                              onChange={(v) => setNewMasterTaskTemplateForm((f) => ({ ...f, 備註: v }))}
                            />
                          </div>
                          <div className="col-span-2 flex justify-end">
                            <button
                              type="button"
                              disabled={masterTaskTemplatesSaving || !newMasterTaskTemplateForm.任務名稱.trim()}
                              onClick={() => void createMasterTaskTemplateRow()}
                              className="rounded-xl bg-amber-500 px-4 py-2 text-sm font-bold text-slate-900 transition hover:bg-amber-400 disabled:opacity-60"
                            >
                              {masterTaskTemplatesSaving ? "新增中..." : "建立模板"}
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="space-y-2">
                        {masterTaskTemplatesLoading ? (
                          <p className="text-sm text-stone-500">讀取中...</p>
                        ) : masterTaskTemplates.length === 0 ? (
                          <p className="text-sm text-stone-500">尚未設定模板。每日 cron 會依模板自動建立任務。</p>
                        ) : (
                          masterTaskTemplates.map((tpl) => (
                            <div key={tpl.id} className="rounded-xl border border-stone-200 bg-white px-3 py-2">
                              <div className="flex items-center justify-between gap-2">
                                <p className="text-sm font-semibold text-stone-800">
                                  {tpl.任務名稱} · 每月 {tpl.每月幾號} 號（提前 {tpl.提前天數} 天）
                                </p>
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => setEditingMasterTaskTemplateId((prev) => (prev === tpl.id ? null : tpl.id))}
                                    className="rounded-lg bg-stone-200 px-3 py-1 text-xs font-semibold text-stone-700"
                                  >
                                    {editingMasterTaskTemplateId === tpl.id ? "收合" : "編輯"}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void toggleMasterTaskTemplateEnabled(tpl)}
                                    className={`rounded-lg px-3 py-1 text-xs font-semibold ${
                                      tpl.啟用 ? "bg-emerald-100 text-emerald-800" : "bg-stone-200 text-stone-700"
                                    }`}
                                  >
                                    {tpl.啟用 ? "啟用中" : "已停用"}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setPendingDeleteMasterTaskTemplate(tpl)}
                                    className="rounded-lg bg-red-100 px-3 py-1 text-xs font-semibold text-red-700 transition hover:bg-red-200"
                                  >
                                    刪除
                                  </button>
                                </div>
                              </div>
                              <p className="mt-1 text-xs text-stone-500">
                                負責人：{tpl.負責人 || "—"}
                              </p>
                              <p className="mt-1 text-xs text-stone-500">
                                下次觸發：{computeNextTemplateTriggerDateText(tpl.每月幾號, tpl.提前天數)} ｜上次建立月份：{tpl.最後觸發鍵 || "尚未建立"}
                              </p>
                              {editingMasterTaskTemplateId === tpl.id && (
                                <div className="mt-2 grid grid-cols-2 gap-2 rounded-lg border border-stone-100 bg-stone-50 p-2">
                                <InputField
                                  label="任務名稱"
                                  value={masterTaskTemplateDrafts[tpl.id]?.任務名稱 ?? ""}
                                  onChange={(v) =>
                                    setMasterTaskTemplateDrafts((prev) => ({
                                      ...prev,
                                      [tpl.id]: { ...(prev[tpl.id] ?? masterTaskTemplateDrafts[tpl.id]), 任務名稱: v },
                                    }))
                                  }
                                />
                                <SelectField
                                  label="負責人"
                                  value={masterTaskTemplateDrafts[tpl.id]?.負責人 ?? ""}
                                  onChange={(v) =>
                                    setMasterTaskTemplateDrafts((prev) => ({
                                      ...prev,
                                      [tpl.id]: { ...(prev[tpl.id] ?? masterTaskTemplateDrafts[tpl.id]), 負責人: v },
                                    }))
                                  }
                                  options={[
                                    ...new Set([
                                      "",
                                      ...employeeUserNames,
                                      ...(masterTaskTemplateDrafts[tpl.id]?.負責人 &&
                                      !employeeUserNames.includes(masterTaskTemplateDrafts[tpl.id]?.負責人 ?? "")
                                        ? [masterTaskTemplateDrafts[tpl.id]!.負責人]
                                        : []),
                                    ]),
                                  ]}
                                />
                                <div className="grid grid-cols-2 gap-2">
                                  <NumberField
                                    label="每月幾號"
                                    value={masterTaskTemplateDrafts[tpl.id]?.每月幾號 ?? "1"}
                                    onChange={(v) =>
                                      setMasterTaskTemplateDrafts((prev) => ({
                                        ...prev,
                                        [tpl.id]: { ...(prev[tpl.id] ?? masterTaskTemplateDrafts[tpl.id]), 每月幾號: v || "1" },
                                      }))
                                    }
                                  />
                                  <NumberField
                                    label="提前天數"
                                    value={masterTaskTemplateDrafts[tpl.id]?.提前天數 ?? "0"}
                                    onChange={(v) =>
                                      setMasterTaskTemplateDrafts((prev) => ({
                                        ...prev,
                                        [tpl.id]: { ...(prev[tpl.id] ?? masterTaskTemplateDrafts[tpl.id]), 提前天數: v || "0" },
                                      }))
                                    }
                                  />
                                </div>
                                <div className="col-span-2">
                                  <TextAreaField
                                    label="備註"
                                    value={masterTaskTemplateDrafts[tpl.id]?.備註 ?? ""}
                                    onChange={(v) =>
                                      setMasterTaskTemplateDrafts((prev) => ({
                                        ...prev,
                                        [tpl.id]: { ...(prev[tpl.id] ?? masterTaskTemplateDrafts[tpl.id]), 備註: v },
                                      }))
                                    }
                                  />
                                </div>
                                <div className="col-span-2 flex justify-end">
                                  <button
                                    type="button"
                                    disabled={masterTaskTemplatesSaving || !(masterTaskTemplateDrafts[tpl.id]?.任務名稱 ?? "").trim()}
                                    onClick={() => void saveMasterTaskTemplateRow(tpl.id)}
                                    className="rounded-lg bg-stone-800 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-stone-700 disabled:opacity-60"
                                  >
                                    儲存模板
                                  </button>
                                </div>
                                </div>
                              )}
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  )}
                </section>
              )}

              <section>
                <h3 className="mb-3 text-base font-bold text-amber-800">金額與成本</h3>
                {!canViewSelectedMasterAmounts ? (
                  <p className="rounded-lg border border-stone-200 bg-stone-50 px-3 py-3 text-sm text-stone-600">
                    金額僅<strong className="text-stone-800">本專案相關人員</strong>
                    （或董事長／管理者）可查看；列表亦不對外顯示。
                  </p>
                ) : (
                  <>
                {isEditingMaster ? (
                  <p className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                    金額欄位開放修改；儲存後會留下<strong className="font-semibold">修改紀錄</strong>（含修改人與變更前後金額）。
                  </p>
                ) : null}
                <div className="grid grid-cols-2 gap-x-4 gap-y-3">
                  {isEditingMaster ? (
                    <NumberField
                      label="專案總金額未稅"
                      value={editMasterForm.專案總金額未稅}
                      onChange={(v) =>
                        setEditMasterForm((f) => ({
                          ...f,
                          專案總金額未稅: v,
                          專案營收: calc專案營收(v, f.專案成本, f.KOL費用未稅),
                        }))
                      }
                    />
                  ) : (
                    <Field label="專案總金額未稅" value={formatAmount(selectedMaster.專案總金額未稅)} />
                  )}

                  {isEditingMaster ? (
                    <div>
                      <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500">專案營收</p>
                      <p className="text-sm font-medium text-stone-700 tabular-nums">{formatAmount(editMasterForm.專案營收)}</p>
                      <p className="mt-1 text-xs text-stone-500">{projectRevenueFormulaHint()}</p>
                    </div>
                  ) : (
                    <div>
                      <Field
                        label="專案營收"
                        value={formatAmount(
                          calc專案營收(
                            selectedMaster.專案總金額未稅,
                            selectedMaster.專案成本,
                            selectedMaster.KOL費用未稅
                          )
                        )}
                      />
                      <p className="mt-1 text-xs text-stone-500">{projectRevenueFormulaHint()}</p>
                    </div>
                  )}

                  {isEditingMaster ? (
                    <NumberField
                      label="KOL費用未稅"
                      value={editMasterForm.KOL費用未稅}
                      onChange={(v) =>
                        setEditMasterForm((f) => ({
                          ...f,
                          KOL費用未稅: v,
                          專案營收: calc專案營收(f.專案總金額未稅, f.專案成本, v),
                        }))
                      }
                    />
                  ) : (
                    <Field label="KOL費用未稅" value={formatAmount(selectedMaster.KOL費用未稅)} />
                  )}

                  {isEditingMaster ? (
                    <div>
                      <NumberField
                        label="KOL應收額外成本（車馬費等）"
                        value={editMasterForm.KOL應收額外成本}
                        onChange={(v) => setEditMasterForm((f) => ({ ...f, KOL應收額外成本: v }))}
                      />
                      <p className="mt-1 text-xs text-stone-500">{kolExtraCostHint()}</p>
                    </div>
                  ) : (
                    <div>
                      <Field label="KOL應收額外成本（車馬費等）" value={formatAmount(selectedMaster.KOL應收額外成本)} />
                      <p className="mt-1 text-xs text-stone-500">{kolExtraCostHint()}</p>
                    </div>
                  )}

                  {isEditingMaster ? (
                    <NumberField
                      label="專案額外成本"
                      value={editMasterForm.專案成本}
                      onChange={(v) =>
                        setEditMasterForm((f) => ({
                          ...f,
                          專案成本: v,
                          專案營收: calc專案營收(f.專案總金額未稅, v, f.KOL費用未稅),
                        }))
                      }
                    />
                  ) : (
                    <Field label="專案額外成本" value={formatAmount(selectedMaster.專案成本)} />
                  )}

                  {isPayoutModeB(isEditingMaster ? editMasterForm.專案類型 : selectedMaster.專案類型 ?? "") &&
                  String(isEditingMaster ? editMasterForm.KOL名稱 : selectedMaster.KOL名稱 ?? "").trim() ? (
                    <>
                      <Field label="自來件分潤%數（由 KOL 帶出）" value={selectedMasterPartner?.自來件分潤} />
                      <Field label="SDH開發件分潤%數（由 KOL 帶出）" value={selectedMasterPartner?.["SDH開發分件分潤"]} />
                    </>
                  ) : null}
                </div>
                  </>
                )}
                <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3">
                  {isEditingMaster ? (
                    <SelectField
                      label="專案費用類型"
                      value={editMasterForm.專案費用類型}
                      onChange={(v) => setEditMasterForm((f) => ({ ...f, 專案費用類型: v }))}
                      options={[...new Set([...projectExpenseTypeOptions, editMasterForm.專案費用類型].filter(Boolean))].sort((a, b) =>
                        a.localeCompare(b, "zh-TW")
                      )}
                      className="col-span-2"
                    />
                  ) : (
                    <div className="col-span-2">
                      <Field label="專案費用類型" value={selectedMaster.專案費用類型} />
                    </div>
                  )}
                </div>
              </section>

              {canViewSelectedMasterAmounts ? (
                <MasterEditHistory
                  logs={masterEditLogs}
                  loading={masterEditLogsLoading}
                  open={masterEditLogsOpen}
                  onToggle={toggleMasterEditLogs}
                />
              ) : null}

              {showHiddenMasterBlocks && (
              <section>
                <h3 className="mb-3 text-base font-bold text-amber-800">收款表單</h3>
                <PaymentCollectionLink
                  專案ID={String(selectedMaster.專案ID ?? "").trim()}
                  hasInvoices={selectedMasterHasInvoices}
                  showSubmissions
                />
              </section>
              )}

              {showHiddenMasterBlocks && String(selectedMaster.KOL名稱 ?? "").trim() && (
                <section>
                  <h3 className="mb-3 text-base font-bold text-amber-800">KOL 請款發票</h3>
                  <p className="mb-3 text-xs text-stone-500">
                    KOL 向 SDH 請款時開立之發票；同一發票號碼可填在多個專案（多案併開一張）。
                  </p>
                  {masterKolInvoiceNotice && (
                    <p className="mb-3 rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-900">{masterKolInvoiceNotice}</p>
                  )}
                  <div className="grid grid-cols-2 gap-3">
                    <InputField
                      label="KOL 發票號碼"
                      value={masterKolInvoiceForm.KOL發票號碼}
                      onChange={(v) => setMasterKolInvoiceForm((f) => ({ ...f, KOL發票號碼: v }))}
                      className="col-span-2 sm:col-span-1"
                    />
                    <div className="col-span-2 sm:col-span-1">
                      <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-stone-500">KOL 發票日期</label>
                      <input
                        type="date"
                        value={masterKolInvoiceForm.KOL發票日期}
                        onChange={(e) => setMasterKolInvoiceForm((f) => ({ ...f, KOL發票日期: e.target.value }))}
                        className="w-full rounded-xl border border-stone-300 bg-stone-50 px-3 py-2.5 text-sm font-medium text-stone-900"
                      />
                    </div>
                    <InputField
                      label="KOL 發票金額"
                      value={masterKolInvoiceForm.KOL發票金額}
                      onChange={(v) => setMasterKolInvoiceForm((f) => ({ ...f, KOL發票金額: v }))}
                      className="col-span-2 sm:col-span-1"
                    />
                    <InputField
                      label="備註"
                      value={masterKolInvoiceForm.KOL發票備註}
                      onChange={(v) => setMasterKolInvoiceForm((f) => ({ ...f, KOL發票備註: v }))}
                      className="col-span-2 sm:col-span-1"
                    />
                  </div>
                  {masterKolInvoiceApplyCandidates.length > 0 && masterKolInvoiceForm.KOL發票號碼.trim() ? (
                    <label className="mt-3 flex cursor-pointer items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/50 px-3 py-2 text-xs text-stone-700">
                      <input
                        type="checkbox"
                        checked={masterKolInvoiceApplyToOthers}
                        onChange={(e) => setMasterKolInvoiceApplyToOthers(e.target.checked)}
                        className="mt-0.5"
                      />
                      <span>
                        同一張發票套用到其他 {masterKolInvoiceApplyCandidates.length} 個未填號碼的專案
                        <span className="mt-0.5 block text-[10px] text-stone-500">
                          {masterKolInvoiceApplyCandidates
                            .slice(0, 3)
                            .map((c) => c.專案名稱)
                            .join("、")}
                          {masterKolInvoiceApplyCandidates.length > 3
                            ? ` 等 ${masterKolInvoiceApplyCandidates.length} 案`
                            : ""}
                          （僅內部後台可見）
                        </span>
                      </span>
                    </label>
                  ) : null}
                  <div className="mt-3 flex flex-wrap justify-end gap-2">
                    <button
                      type="button"
                      disabled={!selectedMaster.專案ID}
                      onClick={() => openKolLaborReceipt(String(selectedMaster.專案ID ?? ""))}
                      className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-sm font-semibold text-amber-950 hover:bg-amber-100 disabled:opacity-60"
                      title="僅勞務報酬請款可下載；若尚未填勞報會顯示錯誤"
                    >
                      下載勞報收據
                    </button>
                    {masterKolInvoiceForm.KOL發票號碼.trim() || masterKolInvoiceForm.KOL發票金額.trim() ? (
                      <button
                        type="button"
                        disabled={masterKolInvoiceSaving || !selectedMaster.專案ID}
                        onClick={async () => {
                          if (
                            !window.confirm(
                              "確定清除此專案的 KOL 請款憑證？清除後會回到可請款（同批未匯款專案會一併撤回）。"
                            )
                          ) {
                            return;
                          }
                          setMasterKolInvoiceSaving(true);
                          setMasterKolInvoiceNotice(null);
                          try {
                            const res = await fetch("/api/kol-invoices", {
                              method: "DELETE",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({ 專案ID: selectedMaster.專案ID }),
                            });
                            const data = (await safeResJson(res)) as {
                              ok?: boolean;
                              error?: string;
                              cleared?: number;
                            };
                            if (!res.ok || !data.ok) {
                              setMasterKolInvoiceNotice(data.error ?? "清除失敗");
                              return;
                            }
                            setMasterKolInvoiceForm({
                              KOL發票號碼: "",
                              KOL發票日期: "",
                              KOL發票金額: "",
                              KOL發票備註: "",
                            });
                            setMasterKolInvoiceNotice(
                              data.cleared && data.cleared > 1
                                ? `已清除 ${data.cleared} 筆請款憑證`
                                : "已清除請款憑證，狀態回到可請款"
                            );
                            void loadKolRemittanceList();
                          } catch (e) {
                            setMasterKolInvoiceNotice(e instanceof Error ? e.message : "清除失敗");
                          } finally {
                            setMasterKolInvoiceSaving(false);
                          }
                        }}
                        className="rounded-xl border border-rose-200 bg-white px-4 py-2 text-sm font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-60"
                      >
                        清除請款憑證
                      </button>
                    ) : null}
                    <button
                      type="button"
                      disabled={masterKolInvoiceSaving || !selectedMaster.專案ID}
                      onClick={async () => {
                        setMasterKolInvoiceSaving(true);
                        setMasterKolInvoiceNotice(null);
                        try {
                          const applyToProjectIds =
                            masterKolInvoiceApplyToOthers && masterKolInvoiceForm.KOL發票號碼.trim()
                              ? masterKolInvoiceApplyCandidates.map((c) => c.專案ID)
                              : [];
                          const res = await fetch("/api/kol-invoices", {
                            method: "PATCH",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                              專案ID: selectedMaster.專案ID,
                              KOL發票號碼: masterKolInvoiceForm.KOL發票號碼.trim() || null,
                              KOL發票日期: masterKolInvoiceForm.KOL發票日期.trim() || null,
                              KOL發票金額: masterKolInvoiceForm.KOL發票金額.trim().replace(/,/g, "") || null,
                              KOL發票備註: masterKolInvoiceForm.KOL發票備註.trim() || null,
                              applyToProjectIds,
                            }),
                          });
                          const data = (await safeResJson(res)) as { ok?: boolean; error?: string; updated?: number };
                          if (!res.ok || !data.ok) {
                            setMasterKolInvoiceNotice(data.error ?? "儲存失敗");
                            return;
                          }
                          setMasterKolInvoiceNotice(
                            data.updated && data.updated > 1
                              ? `KOL 發票已儲存，並套用到 ${data.updated} 個專案`
                              : "KOL 發票已儲存"
                          );
                          setMasterKolInvoiceApplyToOthers(false);
                          setMasterKolInvoiceApplyCandidates((prev) =>
                            applyToProjectIds.length
                              ? prev.filter((c) => !applyToProjectIds.includes(c.專案ID))
                              : prev
                          );
                        } catch (e) {
                          setMasterKolInvoiceNotice(e instanceof Error ? e.message : "儲存失敗");
                        } finally {
                          setMasterKolInvoiceSaving(false);
                        }
                      }}
                      className="rounded-xl bg-amber-500 px-4 py-2 text-sm font-bold text-slate-900 hover:bg-amber-400 disabled:opacity-60"
                    >
                      {masterKolInvoiceSaving ? "儲存中…" : "儲存 KOL 發票"}
                    </button>
                  </div>
                </section>
              )}

              <section>
                <h3 className="mb-3 text-base font-bold text-amber-800">人員與分潤設定</h3>
                <div className="grid grid-cols-2 gap-x-4 gap-y-3">
                  <Field
                    label={isTwoRolePayoutProject(selectedMaster) ? "專案PM" : "執行PM"}
                    value={
                      String((isEditingMaster ? editMasterForm.執行管理員 : selectedMaster?.執行管理員) ?? "").trim()
                        ? `${isEditingMaster ? editMasterForm.執行管理員 : selectedMaster?.執行管理員 ?? ""}${
                            String((isEditingMaster ? editMasterForm.執行管理員分潤成數 : selectedMaster?.執行管理員分潤成數) ?? "").trim()
                              ? ` · ${isEditingMaster ? editMasterForm.執行管理員分潤成數 : selectedMaster?.執行管理員分潤成數 ?? ""}`
                              : ""
                          }`
                        : "—"
                    }
                  />
                  <Field
                    label={isTwoRolePayoutProject(selectedMaster) ? "主管" : "直屬主管"}
                    value={
                      String((isEditingMaster ? editMasterForm.直屬主管 : selectedMaster?.直屬主管) ?? "").trim()
                        ? `${isEditingMaster ? editMasterForm.直屬主管 : selectedMaster?.直屬主管 ?? ""}${
                            String((isEditingMaster ? editMasterForm.直屬主管分潤成數 : selectedMaster?.直屬主管分潤成數) ?? "").trim()
                              ? ` · ${isEditingMaster ? editMasterForm.直屬主管分潤成數 : selectedMaster?.直屬主管分潤成數 ?? ""}`
                              : ""
                          }`
                        : "—"
                    }
                  />
                  {isEditingMaster ? (
                    <SearchableSelectField
                      label="KOL名稱"
                      value={editMasterForm.KOL名稱}
                      onChange={(v) => setEditMasterForm((f) => ({ ...f, KOL名稱: v }))}
                      options={[...new Set([...kolNameOptionsFromDb, editMasterForm.KOL名稱].filter(Boolean))].sort((a, b) =>
                        a.localeCompare(b, "zh-Hant")
                      )}
                      searchPlaceholder="搜尋 KOL…"
                      emptyHint="尚無合作夥伴資料時請先至「合作夥伴」新增 KOL"
                    />
                  ) : (
                    <Field label="KOL名稱" value={selectedMaster.KOL名稱} />
                  )}
                  {isEditingMaster && (
                    <SimilarProjectNotice
                      id="edit-similar-notice"
                      matches={editSimilarMatches}
                      acknowledged={editSimilarAck}
                      onAcknowledge={(on) => setEditSimilarAckKey(on ? editSimilarKey : "")}
                    />
                  )}
                  {!isTwoRolePayoutProject(selectedMaster) && (isPayoutModeB(isEditingMaster ? editMasterForm.專案類型 : selectedMaster.專案類型 ?? "") ? (
                    <>
                      {isEditingMaster ? (
                        <SelectField label="專案開發人" value={editMasterForm.專案開發人} onChange={(v) => setEditMasterForm((f) => ({ ...f, 專案開發人: v }))} options={employeeUserNames} />
                      ) : (
                        <Field label="專案開發人" value={selectedMaster.專案開發人} />
                      )}
                      {isEditingMaster ? (
                        <SelectField
                          label="KOL引薦人"
                          value={editMasterForm.KOL開發者}
                          onChange={(v) => setEditMasterForm((f) => ({ ...f, KOL開發者: v }))}
                          options={[...new Set([...employeeUserNames, editMasterForm.KOL開發者].filter(Boolean))]}
                        />
                      ) : (
                        <Field label="KOL引薦人" value={selectedMaster.KOL開發者 || selectedMasterPartner?.KOL開發者} />
                      )}
                    </>
                  ) : (
                    <>
                      {isEditingMaster ? (
                        <SelectField
                          label="專案BDPM"
                          value={editMasterForm.專案BDPM}
                          onChange={(v) => setEditMasterForm((f) => ({ ...f, 專案BDPM: v }))}
                          options={[...new Set([...employeeUserNames, editMasterForm.專案BDPM].filter(Boolean))]}
                        />
                      ) : (
                        <Field label="專案BDPM" value={selectedMaster.專案BDPM} />
                      )}
                      {isEditingMaster ? (
                        <SelectField label="專案引薦人" value={editMasterForm.專案引薦人} onChange={(v) => setEditMasterForm((f) => ({ ...f, 專案引薦人: v }))} options={employeeUserNames} />
                      ) : (
                        <Field label="專案引薦人" value={selectedMaster.專案引薦人} />
                      )}
                      {isEditingMaster ? (
                        <SelectField label="專案管理員" value={editMasterForm.專案管理員} onChange={(v) => setEditMasterForm((f) => ({ ...f, 專案管理員: v }))} options={employeeUserNames} />
                      ) : (
                        <Field label="專案管理員" value={selectedMaster.專案管理員} />
                      )}
                    </>
                  ))}
                </div>
              </section>

              <section>
                <button
                  type="button"
                  onClick={() => setExtraBonusOpen((open) => !open)}
                  className="rounded-full border border-stone-200 bg-white px-3 py-1 text-xs font-semibold text-stone-600 hover:bg-stone-50"
                >
                  {extraBonusOpen ? "收合額外獎金" : "查看額外獎金"}
                </button>
                {extraBonusOpen ? (
                <>
                <p className="mb-3 mt-3 text-xs text-stone-500">
                  可新增多筆、不同領取人；成數空白、金額手填。重算分潤不會覆蓋。僅董事長／會計可改。
                </p>
                {selectedMasterExtraBonuses.length > 0 ? (
                  <div className="mb-3 overflow-hidden rounded-xl border border-stone-200">
                    <table className="min-w-full text-left text-sm">
                      <thead className="bg-stone-50 text-xs font-semibold uppercase tracking-wide text-stone-500">
                        <tr>
                          <th className="px-3 py-2">領取人</th>
                          <th className="px-3 py-2">金額</th>
                          {canEditExtraBonus ? <th className="px-3 py-2 text-right">操作</th> : null}
                        </tr>
                      </thead>
                      <tbody>
                        {selectedMasterExtraBonuses.map((row) => {
                          const id = String(row.id ?? "");
                          return (
                            <tr key={id || `${row.領取人}-${row.分潤金額}`} className="border-t border-stone-100">
                              <td className="px-3 py-2 font-medium text-stone-800">{row.領取人 || "—"}</td>
                              <td className="px-3 py-2 tabular-nums text-stone-700">
                                {row.分潤金額 ? Number(row.分潤金額).toLocaleString("zh-TW") : "—"}
                              </td>
                              {canEditExtraBonus ? (
                                <td className="px-3 py-2 text-right">
                                  <button
                                    type="button"
                                    disabled={extraBonusSaving}
                                    onClick={() => {
                                      setExtraBonusEditingId(id || null);
                                      setExtraBonusDraftRecipient(String(row.領取人 ?? ""));
                                      setExtraBonusDraftAmount(String(row.分潤金額 ?? ""));
                                      setExtraBonusError(null);
                                    }}
                                    className="mr-2 text-xs font-semibold text-amber-800 hover:underline disabled:opacity-50"
                                  >
                                    編輯
                                  </button>
                                  <button
                                    type="button"
                                    disabled={extraBonusSaving || !id}
                                    onClick={() => void removeExtraBonus(id)}
                                    className="text-xs font-semibold text-red-600 hover:underline disabled:opacity-50"
                                  >
                                    刪除
                                  </button>
                                </td>
                              ) : null}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="mb-3 text-sm text-stone-500">尚無額外獎金</p>
                )}
                {canEditExtraBonus ? (
                  <div className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-xl border border-dashed border-amber-300/80 bg-amber-50/40 p-3">
                    <SelectField
                      label="領取人"
                      value={extraBonusDraftRecipient}
                      onChange={setExtraBonusDraftRecipient}
                      options={[
                        ...new Set(
                          [...employeeUserNames, extraBonusDraftRecipient].filter(Boolean)
                        ),
                      ]}
                    />
                    <InputField
                      label="金額"
                      type="number"
                      value={extraBonusDraftAmount}
                      onChange={setExtraBonusDraftAmount}
                    />
                    <div className="col-span-2 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={extraBonusSaving}
                        onClick={() => void saveExtraBonus()}
                        className="rounded-xl bg-amber-500 px-4 py-2 text-sm font-bold text-slate-900 hover:bg-amber-400 disabled:opacity-60"
                      >
                        {extraBonusSaving
                          ? "儲存中…"
                          : extraBonusEditingId
                            ? "更新額外獎金"
                            : "新增加外獎金"}
                      </button>
                      {extraBonusEditingId ? (
                        <button
                          type="button"
                          disabled={extraBonusSaving}
                          onClick={() => {
                            setExtraBonusEditingId(null);
                            setExtraBonusDraftRecipient("");
                            setExtraBonusDraftAmount("");
                            setExtraBonusError(null);
                          }}
                          className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm font-semibold text-stone-600 hover:bg-stone-50 disabled:opacity-50"
                        >
                          取消編輯
                        </button>
                      ) : null}
                      {extraBonusError ? (
                        <p className="text-sm font-medium text-red-600">{extraBonusError}</p>
                      ) : null}
                    </div>
                  </div>
                ) : null}
                </>
                ) : null}
              </section>

              <section className="rounded-2xl border border-sky-200 bg-sky-50/60 p-4">
                <h3 className="text-base font-bold text-sky-950">發票資訊</h3>
                <p className="mt-1 mb-3 text-xs leading-relaxed text-stone-500">開立發票時會帶入這些欄位。品名會寫進發票明細；沒填就用專案名稱。</p>
                <div className="grid grid-cols-2 gap-x-4 gap-y-3">
                  {isEditingMaster ? (
                    <InputField label="廠商名稱（發票抬頭）" value={editMasterForm.廠商名稱} onChange={(v) => setEditMasterForm((f) => ({ ...f, 廠商名稱: v }))} />
                  ) : (
                    <Field label="廠商名稱（發票抬頭）" value={selectedMaster.廠商名稱} />
                  )}
                  {isEditingMaster ? (
                    <InputField
                      label="統一編號"
                      value={editMasterForm.統一編號}
                      onChange={(v) => setEditMasterForm((f) => ({ ...f, 統一編號: v.replace(/\D/g, "").slice(0, 8) }))}
                    />
                  ) : (
                    <Field label="統一編號" value={selectedMaster.統一編號} />
                  )}
                  {isEditingMaster ? (
                    <InputField
                      label="收件人 Email"
                      value={editMasterForm.收件人Email}
                      onChange={(v) => setEditMasterForm((f) => ({ ...f, 收件人Email: v }))}
                    />
                  ) : (
                    <Field label="收件人 Email" value={selectedMaster.收件人Email} />
                  )}
                  {isEditingMaster ? (
                    <InputField label="品名" value={editMasterForm.發票品名} onChange={(v) => setEditMasterForm((f) => ({ ...f, 發票品名: v }))} />
                  ) : (
                    <Field label="品名" value={selectedMaster.發票品名} />
                  )}
                </div>
              </section>

              <section id="master-project-content">
                <h3 className="mb-3 text-base font-bold text-amber-800">內容與備註</h3>
                {isEditingMaster ? (
                  <div className="space-y-4">
                    <TextAreaField label="專案內容" value={editMasterForm.專案內容} onChange={(v) => setEditMasterForm((f) => ({ ...f, 專案內容: v }))} />
                    <TextAreaField label="備註" hint="僅內部，老師看不到" value={editMasterForm.備註} onChange={(v) => setEditMasterForm((f) => ({ ...f, 備註: v }))} />
                    <TextAreaField label="給老師的備註" hint="會顯示在老師的 KOL 後台" value={editMasterForm.老師備註} onChange={(v) => setEditMasterForm((f) => ({ ...f, 老師備註: v }))} />
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div>
                      <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-stone-500">專案內容</p>
                      <p className="whitespace-pre-wrap rounded-xl border border-stone-200/90 bg-stone-50 px-4 py-3 text-sm font-medium text-stone-700">
                        {selectedMaster.專案內容 || "—"}
                      </p>
                    </div>
                    <div>
                      <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-stone-500">備註</p>
                      <p className="mb-1 text-[11px] text-stone-400">僅內部，老師看不到</p>
                      <p className="whitespace-pre-wrap rounded-xl border border-stone-200/90 bg-stone-50 px-4 py-3 text-sm font-medium text-stone-700">
                        {selectedMaster.備註 || "—"}
                      </p>
                    </div>
                    <div>
                      <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-stone-500">給老師的備註</p>
                      <p className="mb-1 text-[11px] text-stone-400">會顯示在老師的 KOL 後台</p>
                      <p className="whitespace-pre-wrap rounded-xl border border-stone-200/90 bg-stone-50 px-4 py-3 text-sm font-medium text-stone-700">
                        {selectedMaster.老師備註 || "—"}
                      </p>
                    </div>
                  </div>
                )}
              </section>
              </>
              )}
            </div>
          </div>
          );
          // 大總表詳情只進右欄，絕不改成浮窗。host 用 dock 本身，進大總表就會掛上。
          if (activeSection !== "master" || !masterDetailHost) return null;
          return createPortal(panel, masterDetailHost);
        })()}

        {showDeleteMasterConfirm && (
          <div className="fixed inset-0 z-[70] flex items-center justify-center bg-stone-900/50 p-4 backdrop-blur-sm">
            <div
              className="w-full max-w-md rounded-2xl border border-stone-200 bg-white p-6 shadow-2xl ring-1 ring-stone-200/80"
              role="dialog"
              aria-modal="true"
              aria-labelledby="delete-master-title"
            >
              <h3 id="delete-master-title" className="text-lg font-bold text-stone-900">
                確認封存專案？
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-stone-600">
                專案將自大總表列表隱藏（封存）。約一個月內可由「異動紀錄」還原；逾期系統會永久清除主檔（任務／分潤／財務一併清除，異動紀錄仍留）。目前關聯：任務{" "}
                {masterDeleteRelatedCounts.tasks} 筆、分潤 {masterDeleteRelatedCounts.payouts} 筆。
              </p>
              <p className="mt-2 text-xs font-medium text-stone-500">專案ID：{selectedMaster.專案ID}</p>
              <div className="mt-6 flex justify-end gap-3">
                <button
                  type="button"
                  disabled={deletingMaster}
                  onClick={() => setShowDeleteMasterConfirm(false)}
                  className="rounded-xl border border-stone-300 bg-stone-50 px-4 py-2 text-sm font-semibold text-stone-600 transition hover:bg-stone-100 disabled:opacity-50"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={deletingMaster}
                  onClick={async () => {
                    setDeletingMaster(true);
                    setSaveMasterError(null);
                    try {
                      const res = await fetch("/api/master", {
                        method: "DELETE",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ id: selectedMaster.id }),
                        cache: "no-store",
                      });
                      const data = (await safeResJson(res)) as { ok?: boolean; error?: string };
                      if (!res.ok || !data.ok) {
                        setSaveMasterError(data.error ?? "刪除失敗");
                        setDeletingMaster(false);
                        return;
                      }
                      setMasterList((prev) => prev.filter((r) => r.id !== selectedMaster.id));
                      setSelectedMaster(null);
                      setIsEditingMaster(false);
                      setShowDeleteMasterConfirm(false);
                      setDeletingMaster(false);
                      await refreshDashboardData(["tasks", "payout", "finance", "master"]);
                    } catch (err) {
                      setSaveMasterError(err instanceof Error ? err.message : "刪除失敗");
                      setDeletingMaster(false);
                    }
                  }}
                  className="rounded-xl bg-red-600 px-4 py-2 text-sm font-bold text-white shadow transition hover:bg-red-500 disabled:opacity-50"
                >
                  {deletingMaster ? "刪除中…" : "確認刪除"}
                </button>
              </div>
            </div>
          </div>
        )}

        {pendingDeleteMasterTaskTemplate && (
          <div className="fixed inset-0 z-[72] flex items-center justify-center bg-stone-900/50 p-4 backdrop-blur-sm">
            <div className="w-full max-w-md rounded-2xl border border-stone-200 bg-white p-6 shadow-2xl ring-1 ring-stone-200/80" role="dialog" aria-modal="true">
              <h3 className="text-lg font-bold text-stone-900">確認刪除模板？</h3>
              <p className="mt-2 text-sm leading-relaxed text-stone-600">
                將永久刪除此排程模板，未來不會再自動建立該任務。此操作無法復原。
              </p>
              <p className="mt-2 text-xs font-medium text-stone-500">
                模板：{pendingDeleteMasterTaskTemplate.任務名稱}（每月 {pendingDeleteMasterTaskTemplate.每月幾號} 號）
              </p>
              <div className="mt-6 flex justify-end gap-3">
                <button
                  type="button"
                  disabled={deletingMasterTaskTemplateId === pendingDeleteMasterTaskTemplate.id}
                  onClick={() => setPendingDeleteMasterTaskTemplate(null)}
                  className="rounded-xl border border-stone-300 bg-stone-50 px-4 py-2 text-sm font-semibold text-stone-600 transition hover:bg-stone-100 disabled:opacity-50"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={deletingMasterTaskTemplateId === pendingDeleteMasterTaskTemplate.id}
                  onClick={() => void deleteMasterTaskTemplateRow(pendingDeleteMasterTaskTemplate.id)}
                  className="rounded-xl bg-red-600 px-4 py-2 text-sm font-bold text-white shadow transition hover:bg-red-500 disabled:opacity-50"
                >
                  {deletingMasterTaskTemplateId === pendingDeleteMasterTaskTemplate.id ? "刪除中…" : "確認刪除"}
                </button>
              </div>
            </div>
          </div>
        )}
        </>
      )}

      {/* 任務 編輯抽屜 */}
      {showChangePassword && (
        <div className="fixed inset-0 z-[65] flex items-center justify-center bg-stone-900/45 px-4 py-6 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-stone-200/90 bg-white p-5 shadow-2xl ring-1 ring-stone-200/80 sm:p-6">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-lg font-bold text-stone-900">修改登入密碼</h2>
              <button
                type="button"
                onClick={() => {
                  setShowChangePassword(false);
                  setChangePasswordError(null);
                  setChangePasswordMessage(null);
                  setChangePasswordForm({ currentPassword: "", newPassword: "", confirmPassword: "" });
                }}
                className="rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-xs font-semibold text-stone-600 transition hover:bg-stone-100"
              >
                關閉
              </button>
            </div>
            <form className="space-y-3" onSubmit={handleChangeMyPassword}>
              <PasswordInputField
                label="目前密碼"
                value={changePasswordForm.currentPassword}
                onChange={(v) => setChangePasswordForm((f) => ({ ...f, currentPassword: v }))}
                autoComplete="current-password"
              />
              <PasswordInputField
                label="新密碼"
                value={changePasswordForm.newPassword}
                onChange={(v) => setChangePasswordForm((f) => ({ ...f, newPassword: v }))}
                autoComplete="new-password"
              />
              <PasswordInputField
                label="確認新密碼"
                value={changePasswordForm.confirmPassword}
                onChange={(v) => setChangePasswordForm((f) => ({ ...f, confirmPassword: v }))}
                autoComplete="new-password"
              />
              {changePasswordError && <p className="rounded-lg bg-amber-100/90 px-3 py-2 text-sm text-amber-900">{changePasswordError}</p>}
              {changePasswordMessage && <p className="rounded-lg bg-emerald-100/90 px-3 py-2 text-sm text-emerald-800">{changePasswordMessage}</p>}
              <button
                type="submit"
                disabled={changingPassword}
                className="w-full rounded-xl bg-amber-500 py-2.5 text-sm font-bold text-stone-900 shadow-md shadow-amber-200/40 transition hover:bg-amber-400 disabled:opacity-50"
              >
                {changingPassword ? "更新中..." : "更新密碼"}
              </button>
            </form>
          </div>
        </div>
      )}

      {pendingDeleteTask && (
        <div className="fixed inset-0 z-[72] flex items-center justify-center bg-stone-900/50 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-stone-200 bg-white p-6 shadow-2xl ring-1 ring-stone-200/80" role="dialog" aria-modal="true">
            <h3 className="text-lg font-bold text-stone-900">確認刪除任務？</h3>
            <p className="mt-2 text-sm leading-relaxed text-stone-600">將永久刪除此任務，此操作無法復原。</p>
            <p className="mt-2 text-xs font-medium text-stone-500">
              任務：{pendingDeleteTask.任務 ?? "—"}
              {pendingDeleteTask.專案名稱 ? ` · ${pendingDeleteTask.專案名稱}` : ""}
            </p>
            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                disabled={deletingTaskId === pendingDeleteTask.任務ID}
                onClick={() => setPendingDeleteTask(null)}
                className="rounded-xl border border-stone-300 bg-stone-50 px-4 py-2 text-sm font-semibold text-stone-600 transition hover:bg-stone-100 disabled:opacity-50"
              >
                取消
              </button>
              <button
                type="button"
                disabled={deletingTaskId === pendingDeleteTask.任務ID}
                onClick={() => void deleteTaskRow(pendingDeleteTask)}
                className="rounded-xl bg-red-600 px-4 py-2 text-sm font-bold text-white shadow transition hover:bg-red-500 disabled:opacity-50"
              >
                {deletingTaskId === pendingDeleteTask.任務ID ? "刪除中…" : "確認刪除"}
              </button>
            </div>
          </div>
        </div>
      )}

      {assignNextSourceTask && (
        <div className="fixed inset-0 z-[73] flex items-center justify-center bg-stone-900/50 p-4 backdrop-blur-sm">
          <div
            className="w-full max-w-lg rounded-2xl border border-stone-200 bg-white p-6 shadow-2xl ring-1 ring-stone-200/80"
            role="dialog"
            aria-modal="true"
            aria-labelledby="assign-next-task-title"
          >
            <h3 id="assign-next-task-title" className="text-lg font-bold text-stone-900">
              完成並指派下一個任務
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-stone-600">
              會先完成「{assignNextSourceTask.任務 || "此任務"}」，再新增下一則任務（預設指派給建立者）。
            </p>
            <div className="mt-4 space-y-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-stone-500">下一個任務名稱</label>
                <input
                  type="text"
                  value={assignNextForm.任務名稱}
                  onChange={(e) => setAssignNextForm((f) => ({ ...f, 任務名稱: e.target.value }))}
                  className="w-full rounded-xl border border-stone-300 bg-stone-50 px-3 py-2 text-sm text-stone-900 focus:border-amber-400/70 focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-stone-500">負責人</label>
                  <select
                    value={assignNextForm.任務負責人}
                    onChange={(e) => setAssignNextForm((f) => ({ ...f, 任務負責人: e.target.value }))}
                    className="w-full rounded-xl border border-stone-300 bg-stone-50 px-3 py-2 text-sm text-stone-900 focus:border-amber-400/70 focus:outline-none"
                  >
                    <option value="">— 未指定 —</option>
                    {[...new Set([...employeeUserNames, assignNextForm.任務負責人].filter(Boolean))].map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-stone-500">到期日</label>
                  <input
                    type="date"
                    value={assignNextForm.到期日}
                    onChange={(e) => setAssignNextForm((f) => ({ ...f, 到期日: e.target.value }))}
                    className="w-full rounded-xl border border-stone-300 bg-stone-50 px-3 py-2 text-sm text-stone-900 focus:border-amber-400/70 focus:outline-none"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-stone-500">任務類型</label>
                <select
                  value={assignNextForm.任務類型}
                  onChange={(e) => setAssignNextForm((f) => ({ ...f, 任務類型: e.target.value }))}
                  className="w-full rounded-xl border border-stone-300 bg-stone-50 px-3 py-2 text-sm text-stone-900 focus:border-amber-400/70 focus:outline-none"
                >
                  <option value="">—</option>
                  {taskTypeOptions.map((o) => (
                    <option key={o} value={o}>
                      {o}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-stone-500">備註</label>
                <textarea
                  value={assignNextForm.備註}
                  onChange={(e) => setAssignNextForm((f) => ({ ...f, 備註: e.target.value }))}
                  rows={2}
                  className="w-full rounded-xl border border-stone-300 bg-stone-50 px-3 py-2 text-sm text-stone-900 focus:border-amber-400/70 focus:outline-none"
                  placeholder="選填，可寫回報內容"
                />
              </div>
              {assignNextError ? <p className="text-sm font-medium text-red-600">{assignNextError}</p> : null}
            </div>
            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                disabled={assignNextSaving}
                onClick={() => setAssignNextSourceTask(null)}
                className="rounded-xl border border-stone-300 bg-stone-50 px-4 py-2 text-sm font-semibold text-stone-600 transition hover:bg-stone-100 disabled:opacity-50"
              >
                取消
              </button>
              <button
                type="button"
                disabled={assignNextSaving}
                onClick={() => void submitCompleteAndAssignNext()}
                className="rounded-xl bg-amber-500 px-4 py-2 text-sm font-bold text-slate-900 shadow transition hover:bg-amber-400 disabled:opacity-50"
              >
                {assignNextSaving ? "處理中…" : "完成並指派"}
              </button>
            </div>
          </div>
        </div>
      )}

      {selectedTask && (
        <div className="fixed inset-0 z-[60] flex items-start justify-end bg-stone-900/30 backdrop-blur-sm">
          <div className="flex h-full w-full max-w-md flex-col border-l border-stone-200/90 bg-white shadow-2xl ring-1 ring-stone-200/80">
            <header className="flex items-center justify-between border-b border-stone-200/90 bg-stone-100/90 px-6 py-4">
              <h2 className="text-xl font-bold tracking-tight text-stone-900">編輯任務</h2>
              <button
                type="button"
                onClick={() => { setSelectedTask(null); setSaveTaskError(null); }}
                className="rounded-xl border border-stone-300 bg-stone-50 px-4 py-2 text-sm font-semibold text-stone-600 transition hover:bg-stone-100"
              >
                關閉
              </button>
            </header>
            <form
              className="flex flex-1 flex-col overflow-y-auto px-6 py-5"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!selectedTask.任務ID) return;
                setSaveTaskError(null);
                setSavingTask(true);
                try {
                  const notifyAssignee =
                    taskEditFormHasNotifyChanges(editTaskForm, selectedTask) &&
                    editTaskForm.任務負責人.trim() !== "";
                  const res = await fetch("/api/tasks", {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                      任務ID: selectedTask.任務ID,
                      任務名稱: editTaskForm.任務名稱.trim() || null,
                      任務類型: editTaskForm.任務類型.trim() || null,
                      負責人: editTaskForm.任務負責人.trim() || null,
                      備註: editTaskForm.備註.trim() || null,
                      到期日: editTaskForm.到期日.trim() || null,
                      任務完成: editTaskForm.任務完成,
                      notifyAssignee,
                    }),
                  });
                  const data = (await safeResJson(res)) as { ok?: boolean; error?: string; task?: TaskRow };
                  if (!res.ok || !data.ok || !data.task) {
                    setSaveTaskError(data.error ?? "更新失敗");
                    setSavingTask(false);
                    return;
                  }
                  setTasks((prev) => prev.map((x) => (x.任務ID === selectedTask.任務ID ? data.task! : x)));
                  setSelectedTask(data.task);
                  await refreshDashboardData(["tasks"]);
                  setEditTaskForm({
                    任務名稱: data.task.任務 ?? "",
                    任務類型: data.task.任務類型 ?? "",
                    任務負責人: data.task.任務負責人 ?? "",
                    到期日: data.task.到期日?.trim() ? data.task.到期日.trim().slice(0, 10) : "",
                    任務完成: Boolean(data.task.任務完成),
                    備註: data.task.備註 ?? "",
                  });
                } catch (err: unknown) {
                  setSaveTaskError(err instanceof Error ? err.message : "更新失敗");
                }
                setSavingTask(false);
              }}
            >
              {saveTaskError && <p className="mb-4 rounded-lg bg-amber-100/90 px-3 py-2 text-sm text-amber-800">{saveTaskError}</p>}
              <div className="mb-4 space-y-1">
                <p className="text-xs font-medium text-stone-500">專案ID：{selectedTask.專案ID ?? "—"}</p>
                <p className="text-sm font-semibold text-amber-800">{selectedTask.專案名稱 ?? "—"}</p>
                <p className="text-xs text-stone-500">
                  建立者：<span className="font-medium text-stone-700">{selectedTask.建立者 ?? "—"}</span>
                </p>
                <p className="text-xs text-stone-500">
                  開始時間（系統）：<span className="font-medium text-stone-700">{formatTaskDisplayTime(selectedTask.開始時間)}</span>
                </p>
                <p className="text-xs text-stone-500">
                  完成時間（系統）：<span className="font-medium text-stone-700">{formatTaskDisplayTime(selectedTask.完成時間)}</span>
                </p>
              </div>
              <div className="space-y-4">
                <div>
                  <label className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-stone-500">
                    任務名稱
                    <TaskProjectInfoButton
                      project={masterByProjectId.get(String(selectedTask.專案ID ?? "").trim())}
                      showAmounts={canViewMasterAmountsForRow(
                        masterByProjectId.get(String(selectedTask.專案ID ?? "").trim())
                      )}
                    />
                  </label>
                  <input
                    type="text"
                    value={editTaskForm.任務名稱}
                    onChange={(e) => setEditTaskForm((f) => ({ ...f, 任務名稱: e.target.value }))}
                    className="w-full rounded-xl border border-stone-300 bg-stone-50 px-3 py-2.5 text-sm font-medium text-stone-900 focus:border-amber-400/70 focus:outline-none focus:ring-2 focus:ring-amber-500/20"
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-stone-500">任務類型</label>
                  <select
                    value={editTaskForm.任務類型}
                    onChange={(e) => setEditTaskForm((f) => ({ ...f, 任務類型: e.target.value }))}
                    className="w-full rounded-xl border border-stone-300 bg-stone-50 px-3 py-2.5 text-sm font-medium text-stone-900 focus:border-amber-400/70 focus:outline-none focus:ring-2 focus:ring-amber-500/20"
                  >
                    <option value="">—</option>
                    {taskTypeOptions.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                    {editTaskForm.任務類型 && !taskTypeOptions.includes(editTaskForm.任務類型) ? (
                      <option value={editTaskForm.任務類型}>{editTaskForm.任務類型}</option>
                    ) : null}
                  </select>
                </div>
                <div>
                  <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-stone-500">任務負責人</label>
                  <select
                    value={editTaskForm.任務負責人}
                    onChange={(e) => setEditTaskForm((f) => ({ ...f, 任務負責人: e.target.value }))}
                    className="w-full rounded-xl border border-stone-300 bg-stone-50 px-3 py-2.5 text-sm font-medium text-stone-900 focus:border-amber-400/70 focus:outline-none focus:ring-2 focus:ring-amber-500/20"
                  >
                    <option value="">— 未指定 —</option>
                    {employeeUserNames.map((name) => (
                      <option key={name} value={name}>{name}</option>
                    ))}
                    {editTaskForm.任務負責人 &&
                    !employeeUserNames.includes(editTaskForm.任務負責人) ? (
                      <option value={editTaskForm.任務負責人}>{editTaskForm.任務負責人}（請改派員工）</option>
                    ) : null}
                  </select>
                </div>
                <div>
                  <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-stone-500">到期日</label>
                  <input
                    type="date"
                    value={editTaskForm.到期日}
                    onChange={(e) => setEditTaskForm((f) => ({ ...f, 到期日: e.target.value }))}
                    className="w-full rounded-xl border border-stone-300 bg-stone-50 px-3 py-2.5 text-sm font-medium text-stone-900 focus:border-amber-400/70 focus:outline-none focus:ring-2 focus:ring-amber-500/20"
                  />
                  <p className="mt-1 text-[11px] text-stone-500">系統每日寄送「即將到期／逾期」通知給負責人（需設定 RESEND 與 CRON_SECRET）。</p>
                </div>
                <div>
                  <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-stone-500">備註</label>
                  <textarea
                    value={editTaskForm.備註}
                    onChange={(e) => setEditTaskForm((f) => ({ ...f, 備註: e.target.value }))}
                    rows={4}
                    className="w-full rounded-xl border border-stone-300 bg-stone-50 px-3 py-2.5 text-sm font-medium text-stone-900 placeholder:text-stone-400 focus:border-amber-400/70 focus:outline-none focus:ring-2 focus:ring-amber-500/20"
                    placeholder="選填"
                  />
                </div>
                <div className="rounded-xl border border-stone-300 bg-stone-50 px-4 py-3">
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-stone-500">完成狀態</p>
                  <TaskCompleteActions
                    task={{ ...selectedTask, 任務完成: editTaskForm.任務完成 }}
                    busy={taskCompleteBusyId === selectedTask.任務ID || assignNextSaving}
                    stack
                    onToggleComplete={toggleTaskComplete}
                    onCompleteAndAssignNext={openCompleteAndAssignNext}
                  />
                </div>
                <p className="text-[11px] text-stone-500">
                  僅變更任務名稱、類型、負責人、到期日或備註後按「儲存」，才會寄信通知負責人；完成／完成並指派不會寄信。
                </p>
              </div>
              <div className="mt-8 space-y-3">
                <button
                  type="button"
                  disabled={savingTask || deletingTaskId === selectedTask.任務ID}
                  onClick={() => setPendingDeleteTask(selectedTask)}
                  className="w-full rounded-xl border border-red-200 bg-red-50 py-2.5 text-sm font-semibold text-red-700 transition hover:bg-red-100 disabled:opacity-60"
                >
                  刪除任務
                </button>
                <button
                  type="submit"
                  disabled={savingTask}
                  className="w-full rounded-xl bg-amber-500 py-3 text-sm font-bold text-slate-900 shadow-lg shadow-amber-200/30 transition hover:bg-amber-400 disabled:opacity-60"
                >
                  {savingTask ? "儲存中…" : "儲存"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

interface TaskDeleteButtonProps {
  task: TaskRow;
  deleting: boolean;
  onRequestDelete: () => void;
}

function TaskDeleteButton({ task, deleting, onRequestDelete }: TaskDeleteButtonProps) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        if (!task.任務ID || deleting) return;
        onRequestDelete();
      }}
      disabled={!task.任務ID || deleting}
      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-red-200 bg-red-50 text-red-600 transition hover:border-red-300 hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-50"
      title="刪除任務"
      aria-label="刪除任務"
    >
      {deleting ? (
        <span className="h-3 w-3 animate-spin rounded-full border-2 border-red-400 border-t-transparent" />
      ) : (
        <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
        </svg>
      )}
    </button>
  );
}

/** 未完成：完成／完成並指派；已完成：可取消完成 */
function TaskCompleteActions({
  task,
  busy,
  compact,
  stack,
  onToggleComplete,
  onCompleteAndAssignNext,
}: {
  task: TaskRow;
  busy?: boolean;
  compact?: boolean;
  /** 側欄等：按鈕直向排滿寬 */
  stack?: boolean;
  onToggleComplete: (task: TaskRow) => void;
  onCompleteAndAssignNext: (task: TaskRow) => void;
}) {
  if (task.任務完成) {
    return (
      <button
        type="button"
        disabled={busy || !task.任務ID}
        onClick={(e) => {
          e.stopPropagation();
          onToggleComplete(task);
        }}
        className={
          stack
            ? "inline-flex w-full items-center justify-center rounded-xl border-2 border-amber-500/60 bg-amber-500/15 px-3 py-2.5 text-sm font-bold text-amber-900 transition hover:bg-amber-100 disabled:opacity-50"
            : "inline-flex h-7 min-w-[2.75rem] items-center justify-center rounded-md border-2 border-amber-500/60 bg-amber-500/15 px-1.5 text-xs font-bold text-amber-900 transition hover:bg-amber-100 disabled:opacity-50"
        }
        title="取消完成"
      >
        ✓ 完成
      </button>
    );
  }
  if (compact) {
    return (
      <div className="mx-auto flex max-w-[7.5rem] flex-col gap-1" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          disabled={busy || !task.任務ID}
          onClick={() => onToggleComplete(task)}
          className="rounded-md border border-stone-300 bg-white px-1.5 py-1 text-[11px] font-semibold text-stone-700 shadow-sm transition hover:border-amber-400 hover:bg-amber-50 disabled:opacity-50"
        >
          完成
        </button>
        <button
          type="button"
          disabled={busy || !task.任務ID}
          onClick={() => onCompleteAndAssignNext(task)}
          className="rounded-md border border-amber-300 bg-amber-50 px-1.5 py-1 text-[11px] font-semibold text-amber-900 transition hover:bg-amber-100 disabled:opacity-50"
          title="完成此任務，並新增下一個任務指派給他人"
        >
          完成並指派
        </button>
      </div>
    );
  }
  if (stack) {
    return (
      <div className="flex flex-col gap-2" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          disabled={busy || !task.任務ID}
          onClick={() => onToggleComplete(task)}
          className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-sm font-semibold text-stone-700 shadow-sm transition hover:border-amber-400 hover:bg-amber-50 disabled:opacity-50"
        >
          完成
        </button>
        <button
          type="button"
          disabled={busy || !task.任務ID}
          onClick={() => onCompleteAndAssignNext(task)}
          className="w-full rounded-xl border border-amber-400 bg-amber-500 px-3 py-2.5 text-sm font-bold text-slate-900 shadow-sm transition hover:bg-amber-400 disabled:opacity-50"
        >
          完成並指派下一個
        </button>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        disabled={busy || !task.任務ID}
        onClick={() => onToggleComplete(task)}
        className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-stone-700 shadow-sm transition hover:border-amber-400 hover:bg-amber-50 disabled:opacity-50"
      >
        完成
      </button>
      <button
        type="button"
        disabled={busy || !task.任務ID}
        onClick={() => onCompleteAndAssignNext(task)}
        className="rounded-lg border border-amber-400 bg-amber-500 px-2.5 py-1.5 text-xs font-bold text-slate-900 shadow-sm transition hover:bg-amber-400 disabled:opacity-50"
      >
        完成並指派下一個
      </button>
    </div>
  );
}

interface FieldProps {
  label: string;
  value: string | null | undefined;
}

function Field({ label, value }: FieldProps) {
  return (
    <div>
      <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500">{label}</p>
      <p className="text-sm font-medium text-stone-700">{value && String(value).trim() ? value : "—"}</p>
    </div>
  );
}

interface InputFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: string;
  className?: string;
}

function InputField({ label, value, onChange, type = "text", className = "" }: InputFieldProps) {
  return (
    <div className={className}>
      <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-stone-500">{label}</label>
      <input
        type={type}
        className="w-full rounded-xl border border-stone-300 bg-stone-50 px-3 py-2.5 text-sm font-medium text-stone-900 placeholder:text-stone-500 focus:border-amber-400/70 focus:outline-none focus:ring-2 focus:ring-amber-500/20"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

interface PasswordInputFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  className?: string;
  autoComplete?: string;
}

function PasswordInputField({ label, value, onChange, className = "", autoComplete }: PasswordInputFieldProps) {
  const [visible, setVisible] = useState(false);
  return (
    <div className={className}>
      <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-stone-500">{label}</label>
      <div className="relative">
        <input
          type={visible ? "text" : "password"}
          autoComplete={autoComplete}
          className="w-full rounded-xl border border-stone-300 bg-stone-50 py-2.5 pl-3 pr-[4.25rem] text-sm font-medium text-stone-900 placeholder:text-stone-500 focus:border-amber-400/70 focus:outline-none focus:ring-2 focus:ring-amber-500/20"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
        <button
          type="button"
          tabIndex={-1}
          onClick={() => setVisible((v) => !v)}
          aria-label={visible ? "隱藏密碼" : "顯示密碼"}
          className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg px-2 py-1 text-xs font-semibold text-stone-600 transition hover:bg-stone-200/80 hover:text-stone-900"
        >
          {visible ? "隱藏" : "顯示"}
        </button>
      </div>
    </div>
  );
}

interface NumberFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  className?: string;
}

function NumberField({ label, value, onChange, className = "" }: NumberFieldProps) {
  return (
    <div className={className}>
      <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-stone-500">{label}</label>
      <input
        type="number"
        inputMode="decimal"
        step="0.01"
        min={0}
        className="w-full rounded-xl border border-stone-300 bg-stone-50 px-3 py-2.5 text-sm font-medium text-stone-900 tabular-nums placeholder:text-stone-500 focus:border-amber-400/70 focus:outline-none focus:ring-2 focus:ring-amber-500/20"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={(e) => {
          const normalized = normalizeDecimalString(e.target.value, 2);
          if (normalized != null && normalized !== e.target.value) onChange(normalized);
        }}
      />
    </div>
  );
}

interface SearchableSelectFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: string[];
  className?: string;
  /** 頂部搜尋框 placeholder */
  searchPlaceholder?: string;
  /** 選項為空時的說明（例如請先至合作夥伴新增） */
  emptyHint?: string;
}

/** 可搜尋下拉：頂部搜尋列 + 選項列表（內嵌展開，避免置於 Modal 內被 overflow 裁切） */
function SearchableSelectField({
  label,
  value,
  onChange,
  options,
  className = "",
  searchPlaceholder = "搜尋…",
  emptyHint,
}: SearchableSelectFieldProps) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  useEffect(() => {
    if (!open) setQ("");
  }, [open]);

  const filtered = useMemo(() => {
    const qq = q.trim().toLowerCase();
    const base = [...new Set(options)].filter(Boolean);
    if (!qq) return base;
    return base.filter((o) => o.toLowerCase().includes(qq));
  }, [options, q]);

  return (
    <div className={`relative z-20 ${className}`} ref={rootRef}>
      <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-stone-500">{label}</label>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 rounded-xl border border-stone-300 bg-stone-50 px-3 py-2.5 text-left text-sm font-medium transition hover:border-amber-300/80 focus:border-amber-400/70 focus:outline-none focus:ring-2 focus:ring-amber-500/20"
      >
        <span className={`min-w-0 truncate ${value ? "text-stone-900" : "text-stone-400"}`}>{value || "請選擇"}</span>
        <span className="shrink-0 text-stone-400" aria-hidden>
          ▾
        </span>
      </button>
      {open && (
        <div className="relative z-30 mt-1.5 rounded-xl border border-stone-200 bg-white p-2 shadow-lg ring-1 ring-stone-200/80">
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={searchPlaceholder}
            className="mb-2 w-full rounded-lg border border-stone-200 bg-stone-50 px-2.5 py-1.5 text-xs text-stone-800 placeholder:text-stone-400 focus:border-amber-400/70 focus:outline-none focus:ring-1 focus:ring-amber-500/30"
            autoComplete="off"
            onMouseDown={(e) => e.stopPropagation()}
          />
          <ul className="max-h-52 overflow-y-auto rounded-lg">
            <li>
              <button
                type="button"
                className="w-full rounded-lg px-2 py-2 text-left text-xs text-stone-500 transition hover:bg-amber-50"
                onClick={() => {
                  onChange("");
                  setOpen(false);
                }}
              >
                （清空）
              </button>
            </li>
            {filtered.map((name) => (
              <li key={name}>
                <button
                  type="button"
                  className={`w-full rounded-lg px-2 py-2 text-left text-xs transition hover:bg-amber-50 ${
                    value === name ? "bg-amber-50/80 font-semibold text-amber-900" : "text-stone-800"
                  }`}
                  onClick={() => {
                    onChange(name);
                    setOpen(false);
                  }}
                >
                  {name}
                </button>
              </li>
            ))}
            {filtered.length === 0 && (
              <li className="px-2 py-3 text-center text-xs leading-relaxed text-stone-400">
                {options.length === 0 ? emptyHint ?? "無可選項目" : "無符合搜尋的項目"}
              </li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
}

interface SelectFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: string[];
  className?: string;
}

function SelectField({ label, value, onChange, options, className = "" }: SelectFieldProps) {
  return (
    <div className={className}>
      <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-stone-500">{label}</label>
      <select
        className="w-full rounded-xl border border-stone-300 bg-stone-50 px-3 py-2.5 text-sm font-medium text-stone-900 focus:border-amber-400/70 focus:outline-none focus:ring-2 focus:ring-amber-500/20 [color-scheme:light]"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">請選擇</option>
        {options.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
    </div>
  );
}

interface DateFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
}

function DateField({ label, value, onChange }: DateFieldProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const openPicker = () => {
    const el = inputRef.current;
    if (!el) return;
    try {
      if (typeof el.showPicker === "function") {
        void el.showPicker();
        return;
      }
    } catch {
      /* 非使用者手勢等情境可能拋錯 */
    }
    el.focus();
    try {
      el.click();
    } catch {
      /* ignore */
    }
  };

  return (
    <div>
      <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-stone-500">{label}</label>
      {/* 整欄可點：原生 date 常只有右側圖示能開日曆；input 設 pointer-events-none，點擊由外層呼叫 showPicker */}
      <div
        className="flex w-full cursor-pointer items-center rounded-xl border border-stone-300 bg-stone-50 px-3 py-2.5 text-sm font-medium text-stone-900 transition [color-scheme:light] focus-within:border-amber-400/70 focus-within:ring-2 focus-within:ring-amber-500/20"
        onClick={openPicker}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openPicker();
          }
        }}
        role="presentation"
      >
        <input
          ref={inputRef}
          type="date"
          tabIndex={0}
          className="pointer-events-none min-w-0 flex-1 border-0 bg-transparent p-0 text-sm font-medium text-stone-900 outline-none [color-scheme:light]"
          value={normalizeDateForInput(value)}
          onChange={(e) => onChange(e.target.value)}
        />
      </div>
    </div>
  );
}

interface TextAreaFieldProps {
  label: string;
  hint?: string;
  value: string;
  onChange: (value: string) => void;
}

function TextAreaField({ label, hint, value, onChange }: TextAreaFieldProps) {
  return (
    <div>
      <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-stone-500">{label}</label>
      {hint ? <p className="-mt-1 mb-1.5 text-[11px] font-normal normal-case tracking-normal text-stone-400">{hint}</p> : null}
      <textarea
        className="w-full rounded-xl border border-stone-300 bg-stone-50 px-3 py-2.5 text-sm font-medium text-stone-900 placeholder:text-stone-500 focus:border-amber-400/70 focus:outline-none focus:ring-2 focus:ring-amber-500/20"
        rows={3}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

