import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import { announcementsToProcess } from "./window.js";

const MARKER = "# managed by paperino --configure";
// arXiv's API may not have the new papers until a few hours after the announcement.
const MIN_DELAY_MS = 5 * 60 * 60 * 1000;

/**
 * Cron weekdays (Sunday = 0) on which local `time` first follows an arXiv announcement.
 * Null if, at some point in the year, that run comes too soon after the announcement.
 */
export function scheduleDays(time: string, now: Date): number[] | null {
  const [hour, minute] = time.split(":").map(Number);
  const days = new Set<number>();
  for (const { announcedAt } of announcementsToProcess(now, 260)) {
    const run = new Date(announcedAt);
    run.setHours(hour, minute, 0, 0);
    if (run < announcedAt) run.setDate(run.getDate() + 1);
    if (run.getTime() - announcedAt.getTime() < MIN_DELAY_MS) return null;
    days.add(run.getDay());
  }
  return [...days].sort();
}

/** Quote for sh; cron also turns a bare `%` into a newline. */
function quote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`.replaceAll("%", "\\%");
}

export function buildJob(opts: {
  time: string;
  days: number[];
  email: boolean;
  node: string;
  cli: string;
}): string {
  const [hour, minute] = opts.time.split(":").map(Number);
  const path = `${dirname(opts.node)}:/usr/local/bin:/usr/bin:/bin`;
  const command = `PATH=${quote(path)} ${quote(opts.node)} ${quote(opts.cli)} --quiet`;
  const email = opts.email ? " --email" : "";
  return `${minute} ${hour} * * ${opts.days} ${command}${email} ${MARKER}`;
}

function isComment(line: string): boolean {
  return line.trimStart().startsWith("#");
}

function isManaged(line: string): boolean {
  return !isComment(line) && line.endsWith(MARKER);
}

export function managedTime(crontab: string): string | null {
  const line = crontab.split("\n").find(isManaged);
  const match = line?.match(/^(\d+) (\d+) /);
  return match ? `${match[2].padStart(2, "0")}:${match[1].padStart(2, "0")}` : null;
}

// The command itself, or its script; not a path that only goes through a paperino folder.
const RUNS_PAPERINO = /paperino\/dist\/cli\.mjs|(^|[\s/'";&|(])paperino(?=['"\s;&|<>)]|$)/;

/** Lines that run paperino but were not written by the wizard. */
export function unmanagedJobs(crontab: string): string[] {
  return crontab
    .split("\n")
    .filter(
      (line) =>
        RUNS_PAPERINO.test(line) &&
        !isComment(line) &&
        !isManaged(line) &&
        !/^\s*\w+\s*=/.test(line), // environment setting, e.g. PATH=
    );
}

export function updateCrontab(crontab: string, job: string | null, remove: string[] = []): string {
  const current = crontab.replace(/\n+$/, "");
  const all = current ? current.split("\n") : [];
  const lines = all.filter((line) => !isManaged(line) && !remove.includes(line));
  if (job === null && lines.length === all.length) return crontab;
  if (job !== null) lines.push(job);
  const text = lines.join("\n").replace(/\n+$/, "");
  return text && `${text}\n`;
}

function runCrontab(arg: string, input?: string) {
  // LC_ALL=C keeps "no crontab for" untranslated.
  return spawnSync("crontab", [arg], {
    input,
    env: { ...process.env, LC_ALL: "C" },
  });
}

/** Refuse bytes that would be written back as U+FFFD, corrupting other people's jobs. */
function decode(bytes: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error("crontab is not valid UTF-8, so it can't be edited safely");
  }
}

/** The user's crontab: "" if they have none, null if there is no `crontab` command. */
export function readCrontab(): string | null {
  const { error, status, stdout, stderr } = runCrontab("-l");
  if (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  if (status === 0) return decode(stdout);
  if (stderr.includes("no crontab for")) return "";
  throw new Error(`crontab -l failed: ${stderr.toString().trim()}`);
}

export function writeCrontab(crontab: string): void {
  const { error, status, stderr } = runCrontab("-", crontab);
  if (error) throw error;
  if (status !== 0) throw new Error(`crontab failed: ${stderr.toString().trim()}`);
}
