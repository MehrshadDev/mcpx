import { renderHeader, ui } from "./ui.js";

function row(cmd: string, desc: string): string {
  return `  ${ui.boldCyan(cmd.padEnd(20))} ${desc}`;
}

export function buildHelpGuide(): string {
  return [
    "",
    renderHeader("mcpx v1.0.0", "Remote MCP Hub CLI"),
    "",
    `  ${ui.dim("Usage:")} mcpx <command> [options]`,
    "",
    ui.section("Setup & Diagnostics"),
    row("init", "Interactive setup wizard (~/.mcpx/config.json)"),
    row("doctor", "Check config, Node network, Tailscale, and Hub health"),
    row("status", "Show mode, proxy, Tailscale state, and endpoints"),
    row("config", "View or update hub settings"),
    "",
    ui.section("Projects"),
    row("add [dir]", "Register a project folder (or --wsl <distro:/path>)"),
    row("list [--json]", "List registered endpoints"),
    row("pause <slug>", "Temporarily disable an endpoint"),
    row("resume <slug>", "Re-enable a paused endpoint"),
    row("rotate <slug>", "Generate a new Bearer Token"),
    row("remove <slug>", "Unregister an endpoint"),
    "",
    ui.section("Server"),
    row("up", "Start Hub (and enable Funnel in tailscale mode)"),
    row("start", "Start local Hub only (without touching Tailscale)"),
    row("down", "Disable Tailscale Funnel exposure"),
    row("logs [slug]", "Show recent audit log entries"),
    "",
    ui.section("Search Console (optional)"),
    row("gsc-add", "Register a Google Search Console endpoint"),
    row("gsc-test <slug>", "Test GSC auth, proxy routing, and access"),
    row("gsc-link <p> <g...>", "Attach GSC endpoint(s) to a project"),
    row("gsc-unlink <p> <g...>", "Detach GSC endpoint(s) from a project"),
    "",
    `  ${ui.dim("Run")} mcpx help <command> ${ui.dim("for detailed flags and options.")}`,
    "",
  ].join("\n");
}
