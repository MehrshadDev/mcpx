export function colorsEnabled(): boolean {
  if (process.env.FORCE_COLOR && process.env.FORCE_COLOR !== "0") return true;
  if (process.env.NO_COLOR) return false;
  return Boolean(process.stdout.isTTY);
}

function wrap(code: string, text: string): string {
  return colorsEnabled() ? `\x1b[${code}m${text}\x1b[0m` : text;
}

export const ui = {
  bold: (s: string) => wrap("1", s),
  dim: (s: string) => wrap("2", s),
  cyan: (s: string) => wrap("36", s),
  boldCyan: (s: string) => wrap("1;36", s),
  green: (s: string) => wrap("32", s),
  yellow: (s: string) => wrap("33", s),
  red: (s: string) => wrap("31", s),
  magenta: (s: string) => wrap("35", s),
  rule: (width = 58) => wrap("2", "\u2500".repeat(width)),
  okBadge: () => wrap("1;32", "[OK]"),
  warnBadge: () => wrap("1;33", "[WARN]"),
  failBadge: () => wrap("1;31", "[FAIL]"),
  infoBadge: () => wrap("36", "[INFO]"),
  section: (title: string) => wrap("1;36", title),
  key: (label: string, width = 16) => wrap("2", label.padEnd(width) + ":"),
};

export function renderHeader(title: string, subtitle?: string): string {
  const inner = subtitle ? `${title}  \u00b7  ${subtitle}` : title;
  const width = Math.max(inner.length + 4, 44);
  const top = `\u256d${"\u2500".repeat(width)}\u256e`;
  const bottom = `\u2570${"\u2500".repeat(width)}\u256f`;
  const padRight = " ".repeat(Math.max(0, width - inner.length - 2));
  const titleRendered = subtitle
    ? `${ui.boldCyan(title)}  ${ui.dim("\u00b7")}  ${ui.dim(subtitle)}`
    : ui.boldCyan(title);
  const mid = `${ui.dim("\u2502")}  ${titleRendered}${padRight}${ui.dim("\u2502")}`;
  return [ui.dim(top), mid, ui.dim(bottom)].join("\n");
}
