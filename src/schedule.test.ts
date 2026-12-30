import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildJob,
  managedTime,
  readCrontab,
  scheduleDays,
  unmanagedJobs,
  updateCrontab,
  writeCrontab,
} from "./schedule.js";

const NOW = new Date("2026-01-07T12:00:00Z");
const JOB =
  "30 9 * * 1,2,3,4,5 PATH='/n/bin:/usr/local/bin:/usr/bin:/bin' '/n/bin/node' '/p/cli.mjs' --quiet --email # managed by paperino --configure";
const OPTS = {
  time: "09:30",
  days: [1, 2, 3, 4, 5],
  email: true,
  node: "/n/bin/node",
  cli: "/p/cli.mjs",
};

const originalTz = process.env.TZ;

afterEach(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

describe("scheduleDays", () => {
  it.each([
    ["America/New_York", "19:00", [1, 2, 3, 4, 5]],
    ["America/New_York", "01:00", [1, 2, 3, 4, 5]],
    ["Europe/Rome", "07:00", [1, 2, 3, 4, 5]],
    ["Europe/Rome", "09:30", [1, 2, 3, 4, 5]],
    ["Asia/Tokyo", "08:00", [2, 3, 4, 5, 6]],
    ["Asia/Tokyo", "18:00", [1, 2, 3, 4, 5]],
    // Less than 5 hours after an announcement, in at least part of the year.
    ["America/New_York", "21:00", null],
    ["America/New_York", "00:30", null],
    ["Europe/Rome", "01:30", null],
    ["Europe/Rome", "06:30", null],
    ["Asia/Tokyo", "09:00", null],
    ["Asia/Tokyo", "11:00", null],
  ])("%s at %s", (tz, time, days) => {
    process.env.TZ = tz;
    expect(scheduleDays(time, NOW)).toEqual(days);
  });
});

describe("buildJob", () => {
  it("builds one marked crontab line with absolute paths", () => {
    expect(buildJob(OPTS)).toBe(JOB);
  });

  it("omits --email without email", () => {
    expect(buildJob({ ...OPTS, email: false })).toBe(JOB.replace(" --email", ""));
  });

  it("quotes paths for sh and escapes % for cron", () => {
    expect(buildJob({ ...OPTS, node: "/a b/50%/it's/node" })).toContain(
      String.raw`'/a b/50\%/it'\''s/node'`,
    );
  });
});

describe("managedTime", () => {
  it("reads the time of the managed line", () => {
    expect(managedTime(`MAILTO=me\n${JOB}\n`)).toBe("09:30");
  });

  it("is null without a managed line", () => {
    expect(managedTime("30 9 * * 1-5 paperino --quiet\n")).toBeNull();
    expect(managedTime(`# ${JOB}\n`)).toBeNull();
  });
});

describe("unmanagedJobs", () => {
  it("returns only paperino jobs the wizard did not write", () => {
    const crontab = [
      "PATH=/home/me/paperino/bin",
      "# 30 9 * * 1-5 paperino",
      "30 9 * * 1-5 paperino --quiet",
      JOB,
      "0 1 * * * backup",
      "",
    ].join("\n");
    expect(unmanagedJobs(crontab)).toEqual(["30 9 * * 1-5 paperino --quiet"]);
  });

  it.each([
    "30 9 * * 1-5 paperino --quiet",
    "30 9 * * 1-5 /usr/local/bin/paperino --quiet --email",
    "0 9 * * * cd /tmp && paperino",
    "0 9 * * * node /x/node_modules/@giacomo-ciro/paperino/dist/cli.mjs --quiet",
    "0 9 * * * paperino>>/tmp/p.log 2>&1",
    "0 9 * * * cd /tmp;paperino; true",
  ])("matches %s", (line) => {
    expect(unmanagedJobs(line)).toEqual([line]);
  });

  it.each([
    "0 2 * * * rsync -a ~/paperino/digests nas:/backup",
    "0 1 * * * tar czf b.tgz /home/me/repos/paperino/docs",
    "0 1 * * * cat /tmp/paperino.log",
  ])("leaves %s alone", (line) => {
    expect(unmanagedJobs(line)).toEqual([]);
  });
});

describe("updateCrontab", () => {
  const other = "# mine\n\nPATH=/bin\n0 1 * * * backup";
  const newJob = JOB.replace("30 9", "0 10");

  it("replaces the managed line and keeps every other line", () => {
    expect(updateCrontab(`${other}\n${JOB}\n@reboot x\n`, newJob)).toBe(
      `${other}\n@reboot x\n${newJob}\n`,
    );
  });

  it("only removes when there is no job", () => {
    expect(updateCrontab(`${other}\n${JOB}\n`, null)).toBe(`${other}\n`);
  });

  it("returns the input unchanged when there is nothing to add or remove", () => {
    for (const crontab of ["0 1 * * * backup\n\n", "0 1 * * * backup", "\n"]) {
      expect(updateCrontab(crontab, null)).toBe(crontab);
    }
  });

  it("drops the lines asked for", () => {
    const old = "30 9 * * 1-5 paperino --quiet";
    expect(updateCrontab(`${old}\n${other}\n`, JOB, [old])).toBe(`${other}\n${JOB}\n`);
  });

  it("ends in exactly one newline, or is empty", () => {
    expect(updateCrontab("", JOB)).toBe(`${JOB}\n`);
    expect(updateCrontab(`${JOB}\n`, null)).toBe("");
  });
});

// PATH holds only a temporary directory, so the real crontab is out of reach.
describe("crontab command", () => {
  const originalPath = process.env.PATH;
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "paperino-crontab-"));
    process.env.PATH = dir;
  });

  afterEach(() => {
    process.env.PATH = originalPath;
    rmSync(dir, { recursive: true, force: true });
  });

  function fakeCrontab(script: string): void {
    const file = join(dir, "crontab");
    writeFileSync(file, `#!/bin/sh\n${script}\n`);
    chmodSync(file, 0o755);
  }

  it("reads the crontab", () => {
    fakeCrontab(`[ "$1" = -l ] && [ "$LC_ALL" = C ] && echo '0 1 * * * backup'`);
    expect(readCrontab()).toBe("0 1 * * * backup\n");
  });

  it("reads an empty string when the user has no crontab", () => {
    fakeCrontab("echo 'no crontab for me' >&2; exit 1");
    expect(readCrontab()).toBe("");
  });

  it("throws rather than mangle a crontab that is not UTF-8", () => {
    fakeCrontab(String.raw`printf '0 1 * * * caf\351\n'`);
    expect(() => readCrontab()).toThrow("not valid UTF-8");
  });

  it("throws on any other failure", () => {
    fakeCrontab("echo 'permission denied' >&2; exit 1");
    expect(() => readCrontab()).toThrow("permission denied");
  });

  it("reads null without a crontab command", () => {
    expect(readCrontab()).toBeNull();
  });

  it("writes through stdin", () => {
    fakeCrontab(`[ "$1" = - ] && /bin/cat > '${dir}/written'`);
    writeCrontab(`${JOB}\n`);
    expect(readFileSync(join(dir, "written"), "utf8")).toBe(`${JOB}\n`);
  });

  it("throws the command's stderr when writing fails", () => {
    fakeCrontab("echo 'bad minute' >&2; exit 1");
    expect(() => writeCrontab(`${JOB}\n`)).toThrow("bad minute");
  });
});
