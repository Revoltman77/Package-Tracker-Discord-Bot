import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { config } from "../config.js";

const LOG_DIR = config.logDir;
if (!existsSync(LOG_DIR)) {
  mkdirSync(LOG_DIR, { recursive: true });
}

const LEVELS = { DEBUG: 0, INFO: 1, WARN: 2, ERROR: 3 };
const COLORS = {
  DEBUG: "\x1b[90m",
  INFO: "\x1b[36m",
  WARN: "\x1b[33m",
  ERROR: "\x1b[31m",
  RESET: "\x1b[0m",
};
const ICONS = { DEBUG: "·", INFO: "✓", WARN: "⚠", ERROR: "✗" };

function minLevel() {
  return LEVELS[config.logLevel] ?? LEVELS.INFO;
}

function serializeData(data) {
  if (data === undefined) return "";
  if (data instanceof Error) {
    return ` | ${data.message}${data.stack ? `\n${data.stack}` : ""}`;
  }
  if (typeof data === "object") {
    try {
      return ` | ${JSON.stringify(data)}`;
    } catch {
      return "";
    }
  }
  return ` | ${String(data)}`;
}

function write(level, source, message, data) {
  if ((LEVELS[level] ?? 1) < minLevel()) return;

  const now = new Date();
  const iso = now.toISOString();
  const suffix = serializeData(data);
  const plainLine = `[${iso}] [${level.padEnd(5)}] [${source}] ${message}${suffix}`;
  const color = COLORS[level] || "";

  console.log(`${color}${ICONS[level]} ${plainLine}${COLORS.RESET}`);

  try {
    const dateKey = iso.slice(0, 10);
    appendFileSync(join(LOG_DIR, `bot-${dateKey}.log`), `${plainLine}\n`, "utf-8");
  } catch {
    // Ignore file write errors
  }
}

export const logger = {
  debug: (source, message, data) => write("DEBUG", source, message, data),
  info: (source, message, data) => write("INFO", source, message, data),
  warn: (source, message, data) => write("WARN", source, message, data),
  error: (source, message, data) => write("ERROR", source, message, data),
};
