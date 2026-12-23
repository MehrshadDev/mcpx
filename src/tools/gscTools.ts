import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { logAudit } from "../core/audit.js";
import {
  GSC_READONLY_SCOPE,
  GSC_WRITE_SCOPE,
  getGscSitemap,
  inspectGscUrl,
  listGscSitemaps,
  listGscSites,
  querySearchAnalytics,
  submitGscSitemap,
  type GscAnalyticsRow,
  type GscInspectionResponse,
  type GscSitemap,
} from "../core/gscClient.js";
import { loadConfig } from "../core/config.js";
import { formatProxySummary, resolveEffectiveProxy } from "../core/proxy.js";
import { isProjectActive, type GscConfig, type ProjectEntry } from "../core/registry.js";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function okText(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

function errText(message: string) {
  return { content: [{ type: "text" as const, text: `ERROR: ${message}` }], isError: true };
}

function formatDateUtc(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addDaysUtc(dateStr: string, delta: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return formatDateUtc(d);
}

function defaultDateRange(days: number, lagDays = 3): { start: string; end: string } {
  const now = new Date();
  const endDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - lagDays));
  const startDate = new Date(endDate.getTime());
  startDate.setUTCDate(startDate.getUTCDate() - (days - 1));
  return { start: formatDateUtc(startDate), end: formatDateUtc(endDate) };
}

function assertValidDate(value: string, label: string): string {
  const v = value.trim();
  if (!DATE_RE.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) {
    throw new Error(`Invalid ${label} "${value}". Use YYYY-MM-DD.`);
  }
  return v;
}

function cell(v: unknown): string {
  return String(v ?? "").replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ").trim();
}

function fmtPct(v: number | undefined): string {
  return `${((v ?? 0) * 100).toFixed(2)}%`;
}

function fmtPos(v: number | undefined): string {
  return (v ?? 0).toFixed(1);
}

function fmtDelta(curr: number, prev: number, decimals = 0): string {
  const d = curr - prev;
  const sign = d > 0 ? "+" : "";
  return `${sign}${d.toFixed(decimals)}`;
}

function fmtPctChange(curr: number, prev: number): string {
  if (prev === 0) return curr > 0 ? "new" : "0.0%";
  const pct = ((curr - prev) / prev) * 100;
  return `${pct > 0 ? "+" : ""}${pct.toFixed(1)}%`;
}

function sortRows(
  rows: GscAnalyticsRow[],
  sortBy: "clicks" | "impressions" | "ctr" | "position",
  sortDir: "asc" | "desc"
): GscAnalyticsRow[] {
  const dir = sortDir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const av = Number(a[sortBy] ?? 0);
    const bv = Number(b[sortBy] ?? 0);
    if (av !== bv) return (av - bv) * dir;
    return (b.impressions ?? 0) - (a.impressions ?? 0);
  });
}

function formatAnalyticsTable(dimensions: string[], rows: GscAnalyticsRow[]): string {
  if (rows.length === 0) return "(no data returned for this range/filter)";
  const headers = [...(dimensions.length > 0 ? dimensions : ["scope"]), "clicks", "impressions", "ctr", "position"];
  const sep = headers.map(() => "---");
  const lines = [`| ${headers.join(" | ")} |`, `| ${sep.join(" | ")} |`];
  for (const r of rows) {
    const keys = dimensions.length > 0 ? dimensions.map((_, idx) => cell(r.keys?.[idx] ?? "")) : ["total"];
    lines.push(
      `| ${[
        ...keys,
        String(r.clicks ?? 0),
        String(r.impressions ?? 0),
        fmtPct(r.ctr),
        fmtPos(r.position),
      ].join(" | ")} |`
    );
  }
  return lines.join("\n");
}

function formatSitemapBlock(sm: GscSitemap): string {
  const lines = [
    `- ${sm.path}`,
    `  type=${sm.type ?? "unknown"} | index=${Boolean(sm.isSitemapsIndex)} | pending=${Boolean(sm.isPending)}`,
    `  errors=${sm.errors ?? 0} | warnings=${sm.warnings ?? 0}`,
    `  lastSubmitted=${sm.lastSubmitted ?? "N/A"} | lastDownloaded=${sm.lastDownloaded ?? "N/A"}`,
  ];
  if (Array.isArray(sm.contents) && sm.contents.length > 0) {
    for (const c of sm.contents) {
      lines.push(`  content[${c.type ?? "unknown"}]: submitted=${c.submitted ?? 0}, indexed=${c.indexed ?? "N/A"}`);
    }
  }
  return lines.join("\n");
}

function formatInspectionReport(url: string, res: GscInspectionResponse): string {
  const ir = res.inspectionResult;
  const idx = ir?.indexStatusResult;
  if (!idx) {
    return `URL: ${url}\nNo indexStatusResult returned.`;
  }
  const canonicalMatch =
    idx.googleCanonical && idx.userCanonical
      ? idx.googleCanonical === idx.userCanonical
        ? "MATCH"
        : "MISMATCH"
      : "N/A";

  const lines = [
    `URL: ${url}`,
    `Verdict: ${idx.verdict ?? "N/A"}`,
    `Coverage state: ${idx.coverageState ?? "N/A"}`,
    `Indexing state: ${idx.indexingState ?? "N/A"}`,
    `Page fetch state: ${idx.pageFetchState ?? "N/A"}`,
    `Robots.txt state: ${idx.robotsTxtState ?? "N/A"}`,
    `Last crawl time: ${idx.lastCrawlTime ?? "N/A"}`,
    `Crawled as: ${idx.crawledAs ?? "N/A"}`,
    `User canonical: ${idx.userCanonical ?? "N/A"}`,
    `Google canonical: ${idx.googleCanonical ?? "N/A"} (${canonicalMatch})`,
  ];
  if (Array.isArray(idx.sitemap) && idx.sitemap.length > 0) {
    lines.push(`Sitemaps: ${idx.sitemap.join(", ")}`);
  }
  if (Array.isArray(idx.referringUrls) && idx.referringUrls.length > 0) {
    lines.push(`Referring URLs: ${idx.referringUrls.slice(0, 10).join(", ")}`);
  }
  if (ir?.mobileUsabilityResult?.verdict) {
    lines.push(`Mobile usability: ${ir.mobileUsabilityResult.verdict}`);
    for (const issue of ir.mobileUsabilityResult.issues ?? []) {
      lines.push(`  - [${issue.severity ?? "ISSUE"}] ${issue.issueType ?? ""} ${issue.message ?? ""}`.trim());
    }
  }
  if (ir?.richResultsResult?.verdict) {
    lines.push(`Rich results: ${ir.richResultsResult.verdict}`);
    for (const group of ir.richResultsResult.detectedItems ?? []) {
      const issueCount = (group.items ?? []).reduce((sum, item) => sum + (item.issues?.length ?? 0), 0);
      lines.push(`  - ${group.richResultType ?? "unknown"} (items=${group.items?.length ?? 0}, issues=${issueCount})`);
    }
  }
  if (ir?.inspectionResultLink) {
    lines.push(`Search Console link: ${ir.inspectionResultLink}`);
  }
  return lines.join("\n");
}

function summarizeRowMetrics(rows: GscAnalyticsRow[]): { clicks: number; impressions: number; ctr: number; position: number } {
  const r = rows[0];
  return {
    clicks: Number(r?.clicks ?? 0),
    impressions: Number(r?.impressions ?? 0),
    ctr: Number(r?.ctr ?? 0),
    position: Number(r?.position ?? 0),
  };
}

interface ResolvedGscTarget {
  entry: ProjectEntry;
  gsc: GscConfig;
  scopes: string[];
}

function getScopesForTarget(entry: ProjectEntry): string[] {
  return entry.permissions.includes("write") ? [GSC_WRITE_SCOPE] : [GSC_READONLY_SCOPE];
}

function matchSiteIdentifier(entry: ProjectEntry, rawNeedle: string): boolean {
  if (!entry.gsc) return false;
  const needle = rawNeedle.trim().toLowerCase().replace(/\/+$/, "");
  if (!needle) return false;
  if (entry.slug.toLowerCase() === needle) return true;
  const siteLower = entry.gsc.siteUrl.toLowerCase().replace(/\/+$/, "");
  if (siteLower === needle) return true;
  if (siteLower.startsWith("sc-domain:")) {
    const domain = siteLower.slice("sc-domain:".length).replace(/\.+$/, "");
    const stripped = needle
      .replace(/^sc-domain:/, "")
      .replace(/^https?:\/\//, "")
      .replace(/\/.*$/, "")
      .replace(/\.+$/, "");
    return stripped === domain;
  }
  try {
    const parsed = new URL(entry.gsc.siteUrl);
    if (parsed.hostname.toLowerCase() === needle) return true;
  } catch {
  }
  return false;
}

function resolveGscTarget(targets: ProjectEntry[], rawSite?: string): ResolvedGscTarget {
  if (targets.length === 0) {
    throw new Error("No active Google Search Console targets are configured.");
  }
  let chosen: ProjectEntry | undefined;
  if (!rawSite || !rawSite.trim()) {
    chosen = targets[0];
  } else {
    chosen = targets.find((t) => matchSiteIdentifier(t, rawSite));
    if (!chosen) {
      const avail = targets.map((t) => `${t.slug} (${t.gsc?.siteUrl ?? "unknown"})`).join(", ");
      throw new Error(`Unknown site "${rawSite}". Available: ${avail}`);
    }
  }
  if (!chosen.gsc) {
    throw new Error(`GSC configuration missing for "${chosen.slug}".`);
  }
  const active = isProjectActive(chosen);
  if (!active.active) {
    throw new Error(`GSC target "${chosen.slug}" is disabled (${active.reason ?? "inactive"}).`);
  }
  return { entry: chosen, gsc: chosen.gsc, scopes: getScopesForTarget(chosen) };
}

function writeGscAudit(
  auditSlug: string,
  targetSlug: string,
  tool: string,
  status: "ok" | "error" | "denied",
  meta: Record<string, unknown> = {}
): void {
  const extra = auditSlug === targetSlug ? meta : { gscTarget: targetSlug, ...meta };
  logAudit(auditSlug, tool, status, extra);
}

export function registerGscTools(
  server: McpServer,
  rawTargets: ProjectEntry[],
  auditSlugOverride?: string
): void {
  const targets = rawTargets.filter((t) => t.kind === "gsc" && t.gsc && isProjectActive(t).active);
  if (targets.length === 0) return;

  const auditSlug = auditSlugOverride ?? targets[0].slug;
  const hasAnyRead = targets.some((t) => t.permissions.includes("read"));
  const hasAnyWrite = targets.some((t) => t.permissions.includes("write"));

  const siteSummary = targets.map((t) => `${t.slug} (${t.gsc?.siteUrl ?? ""})`).join(", ");
  const siteParamDesc =
    targets.length > 1
      ? `Optional GSC property slug, domain, or siteUrl: ${siteSummary}. Default: ${targets[0].slug}`
      : `Optional GSC property slug, domain, or siteUrl (default: ${targets[0].slug})`;

  if (hasAnyRead) {
    server.registerTool(
      "gsc_info",
      {
        description:
          "Show configured Google Search Console property(ies), permissions, active OAuth scopes, proxy state, and API limits/notes.",
        inputSchema: {},
      },
      async () => {
        const proxySummary = formatProxySummary(await resolveEffectiveProxy(loadConfig()));
        const lines = [
          `Endpoint: ${auditSlug}`,
          `Kind: Google Search Console (${targets.length} active property(ies))`,
          `Outbound proxy: ${proxySummary}`,
          "",
          "Properties:",
        ];
        for (const t of targets) {
          if (!t.gsc) continue;
          const scopes = getScopesForTarget(t);
          lines.push(
            `- ${t.slug} -> ${t.gsc.siteUrl}`,
            `  serviceAccount=${t.gsc.serviceEmail} | permissions=${t.permissions.join(", ")} | scope=${scopes.join(", ")}`
          );
        }
        lines.push(
          "",
          "Notes:",
          "  - Search Analytics data typically finalizes with a 2-3 day delay.",
          "  - URL Inspection quota is typically around 2,000 requests/day per property.",
          "  - Requesting indexing for general web pages is not exposed via public Search Console API."
        );
        writeGscAudit(auditSlug, targets[0].slug, "gsc_info", "ok", { targets: targets.length });
        return okText(lines.join("\n"));
      }
    );

    server.registerTool(
      "gsc_list_sites",
      {
        description: "List all verified Google Search Console properties accessible to the service account(s) and their permission levels.",
        inputSchema: {
          site: z.string().optional().describe(siteParamDesc),
        },
      },
      async ({ site }) => {
        try {
          if (site && site.trim()) {
            const target = resolveGscTarget(targets, site);
            if (!target.entry.permissions.includes("read")) {
              return errText(`Read permission is not enabled for "${target.entry.slug}".`);
            }
            const sites = await listGscSites(target.gsc, target.scopes);
            writeGscAudit(auditSlug, target.entry.slug, "gsc_list_sites", "ok", { count: sites.length });
            if (sites.length === 0) {
              return okText("No Search Console properties are currently accessible to this service account.");
            }
            return okText(sites.map((s) => `- ${s.siteUrl} (${s.permissionLevel})`).join("\n"));
          }

          const seenEmails = new Set<string>();
          const blocks: string[] = [];
          let totalCount = 0;
          for (const entry of targets) {
            if (!entry.gsc || !entry.permissions.includes("read")) continue;
            const emailKey = entry.gsc.serviceEmail.toLowerCase();
            if (seenEmails.has(emailKey)) continue;
            seenEmails.add(emailKey);
            const sites = await listGscSites(entry.gsc, getScopesForTarget(entry));
            totalCount += sites.length;
            const body = sites.length
              ? sites.map((s) => `- ${s.siteUrl} (${s.permissionLevel})`).join("\n")
              : "(no accessible properties)";
            blocks.push(seenEmails.size > 1 ? `Service account ${entry.gsc.serviceEmail}:\n${body}` : body);
          }

          writeGscAudit(auditSlug, targets[0].slug, "gsc_list_sites", "ok", { count: totalCount });
          return okText(blocks.length ? blocks.join("\n\n") : "No readable GSC targets configured.");
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          writeGscAudit(auditSlug, targets[0].slug, "gsc_list_sites", "error", { error: msg });
          return errText(msg);
        }
      }
    );

    server.registerTool(
      "gsc_search_analytics",
      {
        description:
          "Query Google Search Console Search Analytics (clicks, impressions, CTR, average position) with flexible dimensions, date range, search type, filters, and sorting.",
        inputSchema: {
          site: z.string().optional().describe(siteParamDesc),
          start_date: z.string().optional().describe("YYYY-MM-DD (default: 28-day window ending 3 days ago)"),
          end_date: z.string().optional().describe("YYYY-MM-DD (default: 3 days ago)"),
          dimensions: z
            .array(z.enum(["query", "page", "country", "device", "date", "searchAppearance"]))
            .max(4)
            .default(["query"])
            .describe("Pass [] for overall totals across the site"),
          search_type: z
            .enum(["web", "image", "video", "news", "discover", "googleNews"])
            .default("web"),
          data_state: z
            .enum(["final", "all"])
            .default("all")
            .describe("final = finalized (~2-3 day lag); all = includes fresh preliminary data"),
          filters: z
            .array(
              z.object({
                dimension: z.enum(["query", "page", "country", "device", "searchAppearance"]),
                operator: z.enum([
                  "contains",
                  "equals",
                  "notContains",
                  "notEquals",
                  "includingRegex",
                  "excludingRegex",
                ]),
                expression: z.string().min(1).max(300),
              })
            )
            .max(10)
            .optional(),
          sort_by: z.enum(["clicks", "impressions", "ctr", "position"]).default("clicks"),
          sort_dir: z.enum(["desc", "asc"]).default("desc"),
          row_limit: z.number().int().min(1).max(500).default(50),
          start_row: z.number().int().min(0).max(25000).default(0),
        },
      },
      async ({ site, start_date, end_date, dimensions, search_type, data_state, filters, sort_by, sort_dir, row_limit, start_row }) => {
        let targetSlug = targets[0].slug;
        try {
          const target = resolveGscTarget(targets, site);
          targetSlug = target.entry.slug;
          if (!target.entry.permissions.includes("read")) {
            return errText(`Read permission is not enabled for "${targetSlug}".`);
          }

          const def = defaultDateRange(28, 3);
          const startDate = start_date ? assertValidDate(start_date, "start_date") : def.start;
          const endDate = end_date ? assertValidDate(end_date, "end_date") : def.end;
          if (startDate > endDate) {
            return errText("start_date must be earlier than or equal to end_date.");
          }

          const needsClientSort = sort_by !== "clicks" || sort_dir !== "desc";
          const fetchLimit = needsClientSort && start_row === 0
            ? Math.min(Math.max(row_limit * 5, 250), 1000)
            : row_limit;

          const body: Record<string, unknown> = {
            startDate,
            endDate,
            dimensions,
            type: search_type,
            rowLimit: fetchLimit,
            startRow: start_row,
          };
          if (search_type === "web" || search_type === "image" || search_type === "video" || search_type === "news") {
            body.dataState = data_state;
          }
          if (filters && filters.length > 0) {
            body.dimensionFilterGroups = [{ groupType: "and", filters }];
          }

          const data = await querySearchAnalytics(target.gsc, target.scopes, body);
          const rawRows = Array.isArray(data.rows) ? data.rows : [];
          const rows = needsClientSort ? sortRows(rawRows, sort_by, sort_dir).slice(0, row_limit) : rawRows;

          writeGscAudit(auditSlug, targetSlug, "gsc_search_analytics", "ok", {
            startDate,
            endDate,
            dimensions,
            search_type,
            rows: rows.length,
          });

          const meta = [
            `Site: ${target.gsc.siteUrl}`,
            `Range: ${startDate} to ${endDate} | type=${search_type} | dataState=${body.dataState ?? "default"}`,
            `Aggregation: ${data.responseAggregationType ?? "auto"} | Sort: ${sort_by} ${sort_dir} | Returned: ${rows.length} row(s)`,
          ];
          if (needsClientSort && rawRows.length > rows.length) {
            meta.push(`Note: Client-sorted over top ${rawRows.length} rows ordered by clicks from GSC.`);
          }
          return okText(`${meta.join("\n")}\n\n${formatAnalyticsTable(dimensions, rows)}`);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          writeGscAudit(auditSlug, targetSlug, "gsc_search_analytics", "error", { error: msg });
          return errText(msg);
        }
      }
    );

    server.registerTool(
      "gsc_compare_periods",
      {
        description:
          "Compare two Search Console date periods (default: last 28 finalized days vs previous 28 days) to spot total trends plus top click and impression gainers/losers.",
        inputSchema: {
          site: z.string().optional().describe(siteParamDesc),
          days: z.number().int().min(1).max(180).default(28),
          current_start: z.string().optional().describe("YYYY-MM-DD"),
          current_end: z.string().optional().describe("YYYY-MM-DD"),
          previous_start: z.string().optional().describe("YYYY-MM-DD"),
          previous_end: z.string().optional().describe("YYYY-MM-DD"),
          dimension: z.enum(["query", "page", "country", "device"]).default("query"),
          search_type: z.enum(["web", "image", "video", "news", "discover", "googleNews"]).default("web"),
          filter_page_contains: z.string().max(300).optional(),
          filter_query_contains: z.string().max(300).optional(),
          limit: z.number().int().min(1).max(50).default(15),
        },
      },
      async ({
        site,
        days,
        current_start,
        current_end,
        previous_start,
        previous_end,
        dimension,
        search_type,
        filter_page_contains,
        filter_query_contains,
        limit,
      }) => {
        let targetSlug = targets[0].slug;
        try {
          const target = resolveGscTarget(targets, site);
          targetSlug = target.entry.slug;
          if (!target.entry.permissions.includes("read")) {
            return errText(`Read permission is not enabled for "${targetSlug}".`);
          }

          let curStart: string;
          let curEnd: string;
          if (current_start || current_end) {
            if (!current_start || !current_end) {
              return errText("Provide both current_start and current_end together.");
            }
            curStart = assertValidDate(current_start, "current_start");
            curEnd = assertValidDate(current_end, "current_end");
          } else {
            const def = defaultDateRange(days, 3);
            curStart = def.start;
            curEnd = def.end;
          }
          if (curStart > curEnd) return errText("current_start must be <= current_end.");

          let prevStart: string;
          let prevEnd: string;
          if (previous_start || previous_end) {
            if (!previous_start || !previous_end) {
              return errText("Provide both previous_start and previous_end together.");
            }
            prevStart = assertValidDate(previous_start, "previous_start");
            prevEnd = assertValidDate(previous_end, "previous_end");
          } else {
            const spanDays = Math.round((Date.parse(`${curEnd}T00:00:00Z`) - Date.parse(`${curStart}T00:00:00Z`)) / 86_400_000) + 1;
            prevEnd = addDaysUtc(curStart, -1);
            prevStart = addDaysUtc(prevEnd, -(spanDays - 1));
          }
          if (prevStart > prevEnd) return errText("previous_start must be <= previous_end.");

          const filters: Array<{ dimension: string; operator: string; expression: string }> = [];
          if (filter_page_contains) {
            filters.push({ dimension: "page", operator: "contains", expression: filter_page_contains });
          }
          if (filter_query_contains) {
            filters.push({ dimension: "query", operator: "contains", expression: filter_query_contains });
          }

          const buildBody = (startDate: string, endDate: string, dims: string[], rowLimit: number) => {
            const body: Record<string, unknown> = {
              startDate,
              endDate,
              dimensions: dims,
              type: search_type,
              rowLimit,
            };
            if (search_type === "web" || search_type === "image" || search_type === "video" || search_type === "news") {
              body.dataState = "final";
            }
            if (filters.length > 0) {
              body.dimensionFilterGroups = [{ groupType: "and", filters }];
            }
            return body;
          };

          const [curTotalRes, prevTotalRes, curDimRes, prevDimRes] = await Promise.all([
            querySearchAnalytics(target.gsc, target.scopes, buildBody(curStart, curEnd, [], 1)),
            querySearchAnalytics(target.gsc, target.scopes, buildBody(prevStart, prevEnd, [], 1)),
            querySearchAnalytics(target.gsc, target.scopes, buildBody(curStart, curEnd, [dimension], 500)),
            querySearchAnalytics(target.gsc, target.scopes, buildBody(prevStart, prevEnd, [dimension], 500)),
          ]);

          const curTot = summarizeRowMetrics(curTotalRes.rows ?? []);
          const prevTot = summarizeRowMetrics(prevTotalRes.rows ?? []);

          type DiffItem = {
            key: string;
            curClicks: number;
            prevClicks: number;
            clicksDelta: number;
            curImpr: number;
            prevImpr: number;
            imprDelta: number;
            curPos: number;
            prevPos: number;
            posDelta: number | null;
          };

          const curMap = new Map<string, GscAnalyticsRow>();
          const prevMap = new Map<string, GscAnalyticsRow>();
          for (const r of curDimRes.rows ?? []) curMap.set(r.keys?.[0] ?? "", r);
          for (const r of prevDimRes.rows ?? []) prevMap.set(r.keys?.[0] ?? "", r);

          const allKeys = new Set([...curMap.keys(), ...prevMap.keys()]);
          const items: DiffItem[] = [];
          for (const key of allKeys) {
            if (!key) continue;
            const c = curMap.get(key);
            const p = prevMap.get(key);
            const curClicks = Number(c?.clicks ?? 0);
            const prevClicks = Number(p?.clicks ?? 0);
            const curImpr = Number(c?.impressions ?? 0);
            const prevImpr = Number(p?.impressions ?? 0);
            const curPos = Number(c?.position ?? 0);
            const prevPos = Number(p?.position ?? 0);
            items.push({
              key,
              curClicks,
              prevClicks,
              clicksDelta: curClicks - prevClicks,
              curImpr,
              prevImpr,
              imprDelta: curImpr - prevImpr,
              curPos,
              prevPos,
              posDelta: c && p ? curPos - prevPos : null,
            });
          }

          const renderDiffTable = (list: DiffItem[]) => {
            if (list.length === 0) return "(none)";
            const rows = [
              `| ${dimension} | clicks (prev -> cur) | Δclicks | impr (prev -> cur) | Δimpr | pos (prev -> cur) |`,
              "| --- | --- | --- | --- | --- | --- |",
            ];
            for (const x of list) {
              const posText = x.posDelta === null
                ? `${x.prevImpr > 0 ? fmtPos(x.prevPos) : "-"} -> ${x.curImpr > 0 ? fmtPos(x.curPos) : "-"}`
                : `${fmtPos(x.prevPos)} -> ${fmtPos(x.curPos)} (${fmtDelta(x.curPos, x.prevPos, 1)})`;
              rows.push(
                `| ${cell(x.key)} | ${x.prevClicks} -> ${x.curClicks} | ${fmtDelta(x.curClicks, x.prevClicks)} | ${x.prevImpr} -> ${x.curImpr} | ${fmtDelta(x.curImpr, x.prevImpr)} | ${posText} |`
              );
            }
            return rows.join("\n");
          };

          const clickGainers = [...items].filter((x) => x.clicksDelta > 0).sort((a, b) => b.clicksDelta - a.clicksDelta).slice(0, limit);
          const clickLosers = [...items].filter((x) => x.clicksDelta < 0).sort((a, b) => a.clicksDelta - b.clicksDelta).slice(0, limit);
          const imprGainers = [...items].filter((x) => x.imprDelta > 0).sort((a, b) => b.imprDelta - a.imprDelta).slice(0, limit);
          const imprLosers = [...items].filter((x) => x.imprDelta < 0).sort((a, b) => a.imprDelta - b.imprDelta).slice(0, limit);

          writeGscAudit(auditSlug, targetSlug, "gsc_compare_periods", "ok", {
            current: `${curStart}..${curEnd}`,
            previous: `${prevStart}..${prevEnd}`,
            dimension,
          });

          const out = [
            `Site: ${target.gsc.siteUrl}`,
            `Current : ${curStart} to ${curEnd}`,
            `Previous: ${prevStart} to ${prevEnd}`,
            `Note: Position delta is current - previous (negative = improved rank, positive = dropped). Row diffs cover top 500 items per period.`,
            "",
            "### Totals",
            `- Clicks: ${prevTot.clicks} -> ${curTot.clicks} (${fmtDelta(curTot.clicks, prevTot.clicks)}, ${fmtPctChange(curTot.clicks, prevTot.clicks)})`,
            `- Impressions: ${prevTot.impressions} -> ${curTot.impressions} (${fmtDelta(curTot.impressions, prevTot.impressions)}, ${fmtPctChange(curTot.impressions, prevTot.impressions)})`,
            `- CTR: ${fmtPct(prevTot.ctr)} -> ${fmtPct(curTot.ctr)} (${fmtDelta(curTot.ctr * 100, prevTot.ctr * 100, 2)} pp)`,
            `- Avg Position: ${fmtPos(prevTot.position)} -> ${fmtPos(curTot.position)} (${fmtDelta(curTot.position, prevTot.position, 1)})`,
            "",
            `### Top Click Gainers (${dimension})`,
            renderDiffTable(clickGainers),
            "",
            `### Top Click Losers (${dimension})`,
            renderDiffTable(clickLosers),
            "",
            `### Top Impression Gainers (${dimension})`,
            renderDiffTable(imprGainers),
            "",
            `### Top Impression Losers (${dimension})`,
            renderDiffTable(imprLosers),
          ].join("\n");

          return okText(out);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          writeGscAudit(auditSlug, targetSlug, "gsc_compare_periods", "error", { error: msg });
          return errText(msg);
        }
      }
    );

    server.registerTool(
      "gsc_quick_wins",
      {
        description:
          "Find SEO quick-win opportunities: (1) striking-distance keywords/pages ranking near page 1-2 with high impressions, and (2) page-1 items with low CTR.",
        inputSchema: {
          site: z.string().optional().describe(siteParamDesc),
          days: z.number().int().min(7).max(180).default(28),
          mode: z.enum(["query", "page", "query_page"]).default("query_page"),
          min_impressions: z.number().int().min(1).max(100000).default(50),
          max_ctr_percent: z.number().min(0.1).max(50).default(3),
          min_position: z.number().min(1).max(100).default(4),
          max_position: z.number().min(1).max(100).default(20),
          limit: z.number().int().min(5).max(50).default(20),
        },
      },
      async ({ site, days, mode, min_impressions, max_ctr_percent, min_position, max_position, limit }) => {
        let targetSlug = targets[0].slug;
        try {
          const target = resolveGscTarget(targets, site);
          targetSlug = target.entry.slug;
          if (!target.entry.permissions.includes("read")) {
            return errText(`Read permission is not enabled for "${targetSlug}".`);
          }
          if (min_position > max_position) {
            return errText("min_position must be <= max_position.");
          }

          const { start, end } = defaultDateRange(days, 3);
          const dimensions = mode === "query_page" ? ["query", "page"] : [mode];
          const data = await querySearchAnalytics(target.gsc, target.scopes, {
            startDate: start,
            endDate: end,
            dimensions,
            type: "web",
            dataState: "final",
            rowLimit: 1000,
          });
          const rows = Array.isArray(data.rows) ? data.rows : [];
          const maxCtr = max_ctr_percent / 100;

          const striking = rows
            .filter(
              (r) =>
                (r.impressions ?? 0) >= min_impressions &&
                (r.position ?? 0) >= min_position &&
                (r.position ?? 0) <= max_position
            )
            .sort((a, b) => (b.impressions ?? 0) - (a.impressions ?? 0))
            .slice(0, limit);

          const lowCtr = rows
            .filter(
              (r) =>
                (r.impressions ?? 0) >= min_impressions &&
                (r.position ?? 0) <= 10 &&
                (r.ctr ?? 0) < maxCtr
            )
            .sort(
              (a, b) =>
                (b.impressions ?? 0) * Math.max(0, 0.05 - (b.ctr ?? 0)) -
                (a.impressions ?? 0) * Math.max(0, 0.05 - (a.ctr ?? 0))
            )
            .slice(0, limit);

          writeGscAudit(auditSlug, targetSlug, "gsc_quick_wins", "ok", {
            start,
            end,
            mode,
            striking: striking.length,
            lowCtr: lowCtr.length,
          });

          const out = [
            `Site: ${target.gsc.siteUrl} | Range: ${start} to ${end} (finalized, top ${rows.length} rows scanned)`,
            "",
            `### Striking Distance (pos ${min_position}-${max_position}, impressions >= ${min_impressions})`,
            formatAnalyticsTable(dimensions, striking),
            "",
            `### Low CTR on Page 1 (pos <= 10, CTR < ${max_ctr_percent}%, impressions >= ${min_impressions})`,
            formatAnalyticsTable(dimensions, lowCtr),
          ].join("\n");

          return okText(out);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          writeGscAudit(auditSlug, targetSlug, "gsc_quick_wins", "error", { error: msg });
          return errText(msg);
        }
      }
    );

    server.registerTool(
      "gsc_inspect_url",
      {
        description:
          "Inspect a single URL belonging to the configured Search Console property (index verdict, coverage, crawl time, robots.txt, Google vs user canonical, rich results).",
        inputSchema: {
          site: z.string().optional().describe(siteParamDesc),
          url: z.string().min(8).describe("Full URL inside the configured site property"),
          language_code: z.string().default("en-US"),
        },
      },
      async ({ site, url, language_code }) => {
        let targetSlug = targets[0].slug;
        try {
          const target = resolveGscTarget(targets, site);
          targetSlug = target.entry.slug;
          if (!target.entry.permissions.includes("read")) {
            return errText(`Read permission is not enabled for "${targetSlug}".`);
          }
          const res = await inspectGscUrl(target.gsc, target.scopes, url, language_code);
          writeGscAudit(auditSlug, targetSlug, "gsc_inspect_url", "ok", { url });
          return okText(formatInspectionReport(url, res));
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          writeGscAudit(auditSlug, targetSlug, "gsc_inspect_url", "error", { url, error: msg });
          return errText(msg);
        }
      }
    );

    server.registerTool(
      "gsc_inspect_urls_batch",
      {
        description:
          "Inspect up to 5 URLs belonging to the configured site property sequentially (respects daily Search Console URL Inspection quota).",
        inputSchema: {
          site: z.string().optional().describe(siteParamDesc),
          urls: z.array(z.string().min(8)).min(1).max(5),
          language_code: z.string().default("en-US"),
        },
      },
      async ({ site, urls, language_code }) => {
        let targetSlug = targets[0].slug;
        try {
          const target = resolveGscTarget(targets, site);
          targetSlug = target.entry.slug;
          if (!target.entry.permissions.includes("read")) {
            return errText(`Read permission is not enabled for "${targetSlug}".`);
          }
          const blocks: string[] = [];
          let okCount = 0;
          for (const u of urls) {
            try {
              const res = await inspectGscUrl(target.gsc, target.scopes, u, language_code);
              blocks.push(formatInspectionReport(u, res));
              okCount++;
            } catch (e) {
              blocks.push(`URL: ${u}\nERROR: ${e instanceof Error ? e.message : String(e)}`);
            }
          }
          writeGscAudit(auditSlug, targetSlug, "gsc_inspect_urls_batch", "ok", { requested: urls.length, okCount });
          return okText(blocks.join("\n\n---\n\n"));
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          writeGscAudit(auditSlug, targetSlug, "gsc_inspect_urls_batch", "error", { error: msg });
          return errText(msg);
        }
      }
    );

    server.registerTool(
      "gsc_list_sitemaps",
      {
        description: "List all sitemaps submitted for the configured Search Console property with errors, warnings, and last download times.",
        inputSchema: {
          site: z.string().optional().describe(siteParamDesc),
        },
      },
      async ({ site }) => {
        let targetSlug = targets[0].slug;
        try {
          const target = resolveGscTarget(targets, site);
          targetSlug = target.entry.slug;
          if (!target.entry.permissions.includes("read")) {
            return errText(`Read permission is not enabled for "${targetSlug}".`);
          }
          const sitemaps = await listGscSitemaps(target.gsc, target.scopes);
          writeGscAudit(auditSlug, targetSlug, "gsc_list_sitemaps", "ok", { count: sitemaps.length });
          if (sitemaps.length === 0) return okText("No sitemaps found for this property.");
          return okText(`Site: ${target.gsc.siteUrl}\n\n${sitemaps.map(formatSitemapBlock).join("\n\n")}`);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          writeGscAudit(auditSlug, targetSlug, "gsc_list_sitemaps", "error", { error: msg });
          return errText(msg);
        }
      }
    );

    server.registerTool(
      "gsc_get_sitemap",
      {
        description: "Fetch detailed status for a specific sitemap URL belonging to the configured Search Console property.",
        inputSchema: {
          site: z.string().optional().describe(siteParamDesc),
          feedpath: z.string().min(8).describe("Full sitemap URL, e.g. https://example.com/sitemap.xml"),
        },
      },
      async ({ site, feedpath }) => {
        let targetSlug = targets[0].slug;
        try {
          const target = resolveGscTarget(targets, site);
          targetSlug = target.entry.slug;
          if (!target.entry.permissions.includes("read")) {
            return errText(`Read permission is not enabled for "${targetSlug}".`);
          }
          const sm = await getGscSitemap(target.gsc, target.scopes, feedpath);
          writeGscAudit(auditSlug, targetSlug, "gsc_get_sitemap", "ok", { feedpath });
          return okText(formatSitemapBlock(sm));
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          writeGscAudit(auditSlug, targetSlug, "gsc_get_sitemap", "error", { feedpath, error: msg });
          return errText(msg);
        }
      }
    );
  }

  if (hasAnyWrite) {
    server.registerTool(
      "gsc_submit_sitemap",
      {
        description: "Submit or resubmit a sitemap URL belonging to the configured Search Console property (requires write permission and Full/Owner access in GSC).",
        inputSchema: {
          site: z.string().optional().describe(siteParamDesc),
          feedpath: z.string().min(8).describe("Full sitemap URL, e.g. https://example.com/sitemap.xml"),
        },
      },
      async ({ site, feedpath }) => {
        let targetSlug = targets[0].slug;
        try {
          const target = resolveGscTarget(targets, site);
          targetSlug = target.entry.slug;
          if (!target.entry.permissions.includes("write")) {
            return errText(`Write permission is not enabled for "${targetSlug}".`);
          }
          await submitGscSitemap(target.gsc, target.scopes, feedpath);
          writeGscAudit(auditSlug, targetSlug, "gsc_submit_sitemap", "ok", { feedpath });
          return okText(`Submitted sitemap to Google Search Console (${target.gsc.siteUrl}): ${feedpath}`);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          writeGscAudit(auditSlug, targetSlug, "gsc_submit_sitemap", "error", { feedpath, error: msg });
          return errText(msg);
        }
      }
    );
  }
}

export function createGscMcpServer(project: ProjectEntry): McpServer {
  if (!project.gsc) {
    throw new Error(`GSC configuration missing for "${project.slug}".`);
  }
  const server = new McpServer({
    name: `mcpx-${project.slug}`,
    version: "1.0.0",
  });
  registerGscTools(server, [project], project.slug);
  return server;
}