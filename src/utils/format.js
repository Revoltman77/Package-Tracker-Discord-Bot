/**
 * Utilitaires de formatage en français pour Discord et les cartes visuelles.
 */

export function formatDateTimeFr(input) {
  if (!input) return "Date inconnue";
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) return String(input);
  return d.toLocaleString("fr-FR", {
    timeZone: "Europe/Paris",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatShortDateTimeFr(input) {
  if (!input) return "";
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) return String(input);
  return d.toLocaleString("fr-FR", {
    timeZone: "Europe/Paris",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatDateLongFr(input) {
  if (!input) return "";
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) return String(input);
  return d.toLocaleDateString("fr-FR", {
    timeZone: "Europe/Paris",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

export function formatDiscordTimestamp(input, style = "f") {
  if (!input) return "";
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) return String(input);
  return `<t:${Math.floor(d.getTime() / 1000)}:${style}>`;
}

export function buildProgressBar(currentStep, totalSteps = 5, isException = false) {
  const safeTotal = Math.max(1, totalSteps);
  const clamped = Math.max(0, Math.min(safeTotal, currentStep || 0));
  const filledEmoji = isException ? "🟥" : clamped >= safeTotal ? "🟩" : "🟦";
  const emptyEmoji = "⬛";
  return filledEmoji.repeat(clamped) + emptyEmoji.repeat(safeTotal - clamped);
}

export function truncate(str, max = 100) {
  if (!str) return "";
  const clean = String(str).replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(1, max - 1))}…`;
}

export function escapeXml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function cleanWhitespace(str) {
  return String(str ?? "").replace(/\s+/g, " ").trim();
}
