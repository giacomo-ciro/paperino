import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline/promises";
import select from "@inquirer/select";
import pc from "picocolors";
import { parse } from "smol-toml";
import { ARXIV_CATEGORY_CODES } from "./arxiv-categories.js";
import { categoryPrompt } from "./category-prompt.js";
import { AGENT_MODELS, AGENT_PROVIDERS, CONFIG_PATH, detectClaudeBinary, detectCodexBinary } from "./config.js";
import { sendTestEmail } from "./email.js";
import { rowPrompt } from "./row-prompt.js";
import {
  buildJob,
  managedTime,
  readCrontab,
  scheduleDays,
  unmanagedJobs,
  updateCrontab,
  writeCrontab,
} from "./schedule.js";
import { checkWritableDir } from "./store.js";
import { patchTomlValue, removeTomlValue } from "./toml.js";
import type { AgentProvider } from "./types.js";

const TOTAL_STEPS = 7;
const EMAIL_ADDRESS_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SUMMARY_LABEL_WIDTH = 20;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const COMMON_CATEGORIES: { code: string; name: string }[] = [
  { code: "cs.CV", name: "Computer Vision" },
  { code: "cs.LG", name: "Machine Learning" },
  { code: "cs.CL", name: "Computation and Language (NLP)" },
  { code: "cs.AI", name: "Artificial Intelligence" },
  { code: "cs.RO", name: "Robotics" },
  { code: "stat.ML", name: "Statistics — Machine Learning" },
];

const CATEGORY_ERROR =
  "not a real arXiv category — see the full taxonomy at https://arxiv.org/category_taxonomy";

/** Validator returns an error string if invalid, or null if the value is OK. */
type Validator = (value: string) => string | null;

/** Checks every code against the real taxonomy. */
function validateCategories(codes: string[]): string | null {
  if (codes.length === 0) return "required — pick at least one category";
  return codes.every((code) => ARXIV_CATEGORY_CODES.has(code)) ? null : CATEGORY_ERROR;
}

/**
 * Rejects relative paths (they'd resolve against wherever paperino was launched
 * from) and paths we couldn't actually write to, so a bad answer is caught here
 * rather than crashing the first real run.
 */
function validateOutDir(value: string): string | null {
  if (!value.startsWith("~") && !isAbsolute(value)) {
    return 'must be an absolute path, or start with "~" for your home directory';
  }
  const expanded = value.startsWith("~") ? join(homedir(), value.slice(1)) : value;
  const problem = checkWritableDir(expanded);
  return problem ? `can't write there: ${problem}` : null;
}

function validateEmailAddress(value: string): string | null {
  return EMAIL_ADDRESS_RE.test(value) ? null : "must be a valid email address";
}

function validateAppPassword(value: string): string | null {
  return /^[a-zA-Z0-9]{16}$/.test(value.replace(/\s/g, ""))
    ? null
    : "must be a 16-character Google app password";
}

function validateTime(value: string): string | null {
  return /^([01]?\d|2[0-3]):[0-5]\d$/.test(value) ? null : "must be a 24-hour time, like 09:30";
}

/** Positive-integer validator, optionally bounded. */
function positiveInteger(label: string, opts: { min?: number; max?: number } = {}): Validator {
  return (value: string) => {
    if (!/^\d+$/.test(value)) return `${label} must be a positive whole number`;
    const n = Number.parseInt(value, 10);
    if (opts.min !== undefined && n < opts.min) return `${label} must be at least ${opts.min}`;
    if (opts.max !== undefined && n > opts.max) return `${label} must be at most ${opts.max}`;
    return null;
  };
}

function say(text: string): void {
  process.stdout.write(`${text}\n`);
}

function summaryLine(label: string, value: string): void {
  say(`${pc.dim(label.padEnd(SUMMARY_LABEL_WIDTH))}${value}`);
}

function heading(step: number, text: string): void {
  process.stdout.write(`\n${pc.bold(`${step}/${TOTAL_STEPS} ${text}`)}\n`);
}

interface Answers {
  agent: AgentProvider;
  typesafeApiKey: string;
  jevCallSize: number;
  minScore: number;
  researchInterests: string;
  arxivCat: string[];
  outDir: string;
  coarseModel: string;
  fineModel: string;
  coarseCallSize: number;
  fineCallSize: number;
  maxWorkers: number;
  senderAddress: string;
  recipientAddress: string;
  appPassword: string;
}

type TomlTable = Record<string, unknown>;

function tableValue(config: TomlTable, name: string): TomlTable {
  const value = config[name];
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as TomlTable : {};
}

function stringValue(table: TomlTable, name: string, fallback: string): string {
  return typeof table[name] === "string" ? table[name] : fallback;
}

function numberValue(table: TomlTable, name: string, fallback: number): number {
  return typeof table[name] === "number" ? table[name] : fallback;
}

function stringArrayValue(table: TomlTable, name: string, fallback: string[]): string[] {
  const value = table[name];
  return Array.isArray(value) && value.every((item) => typeof item === "string") ? value : fallback;
}

export function patchConfigureAnswers(source: string, answers: Answers): string {
  const replacements: Array<[string, string, string | number | string[]]> = [
    ["RUNTIME", "AGENT", answers.agent],
    ["RUNTIME", "TYPESAFE_API_KEY", answers.typesafeApiKey],
    ["RUNTIME", "JEV_CALL_SIZE", answers.jevCallSize],
    ["RESEARCH", "ARXIV_CAT", answers.arxivCat],
    ["RESEARCH", "RESEARCH_INTERESTS", answers.researchInterests],
    ["RESEARCH", "MIN_SCORE", answers.minScore],
    ["OUTPUT", "OUT_DIR", answers.outDir],
    ["STAGES.COARSE", "MODEL", answers.coarseModel],
    ["STAGES.COARSE", "CALL_SIZE", answers.coarseCallSize],
    ["STAGES.FINE", "MODEL", answers.fineModel],
    ["STAGES.FINE", "CALL_SIZE", answers.fineCallSize],
    ["RUNTIME", "MAX_WORKERS", answers.maxWorkers],
    ["EMAIL", "SENDER_ADDRESS", answers.senderAddress],
    ["EMAIL", "RECIPIENT_ADDRESS", answers.recipientAddress],
    ["EMAIL", "APP_PASSWORD", answers.appPassword],
  ];
  const patched = replacements.reduce((current, [table, key, value]) => patchTomlValue(current, table, key, value), source);
  return removeTomlValue(removeTomlValue(patched, "STAGES.COARSE", "MAX_WORKERS"), "STAGES.FINE", "MAX_WORKERS");
}

/** Jev scores lower than Claude and Codex, so it needs a lower threshold. */
const DEFAULT_MIN_SCORE: Record<AgentProvider, number> = { claude: 6, codex: 6, jev: 5 };

/** Switching agents moves an untouched MIN_SCORE to the new agent's default; a custom one stays. */
export function minScoreFor(agent: AgentProvider, previousAgent: AgentProvider, minScore: number): number {
  return agent !== previousAgent && minScore === DEFAULT_MIN_SCORE[previousAgent] ? DEFAULT_MIN_SCORE[agent] : minScore;
}

export function emailSettingsChanged(previous: Pick<Answers, "senderAddress" | "recipientAddress" | "appPassword">, next: Pick<Answers, "senderAddress" | "recipientAddress" | "appPassword">): boolean {
  return previous.senderAddress !== next.senderAddress ||
    previous.recipientAddress !== next.recipientAddress ||
    previous.appPassword !== next.appPassword;
}

/** Interactive configuration wizard. Writes ~/.paperino/config.toml only after the final confirmation. */
export async function runConfigure(configPath: string = CONFIG_PATH): Promise<void> {
  const templatePath = new URL("./bootstrap-config.toml", import.meta.url).pathname;
  const templateSource = readFileSync(templatePath, "utf-8");
  const template = parse(templateSource) as TomlTable;
  const exists = existsSync(configPath);
  const source = exists ? readFileSync(configPath, "utf-8") : templateSource;
  const config = parse(source) as TomlTable;
  const research = tableValue(config, "RESEARCH");
  const templateResearch = tableValue(template, "RESEARCH");
  const output = tableValue(config, "OUTPUT");
  const templateOutput = tableValue(template, "OUTPUT");
  const stages = tableValue(config, "STAGES");
  const templateStages = tableValue(template, "STAGES");
  const coarse = tableValue(stages, "COARSE");
  const templateCoarse = tableValue(templateStages, "COARSE");
  const fine = tableValue(stages, "FINE");
  const templateFine = tableValue(templateStages, "FINE");
  const existingEmail = tableValue(config, "EMAIL");
  const templateEmail = tableValue(template, "EMAIL");
  const runtime = tableValue(config, "RUNTIME");
  const templateRuntime = tableValue(template, "RUNTIME");
  const storedAgent = stringValue(runtime, "AGENT", stringValue(templateRuntime, "AGENT", "claude"));
  const initial = {
    agent: AGENT_PROVIDERS.find((provider) => provider === storedAgent) ?? "claude",
    typesafeApiKey: stringValue(runtime, "TYPESAFE_API_KEY", ""),
    jevCallSize: numberValue(runtime, "JEV_CALL_SIZE", numberValue(templateRuntime, "JEV_CALL_SIZE", 100)),
    minScore: numberValue(research, "MIN_SCORE", numberValue(templateResearch, "MIN_SCORE", 6)),
    researchInterests: stringValue(research, "RESEARCH_INTERESTS", stringValue(templateResearch, "RESEARCH_INTERESTS", "")),
    arxivCat: stringArrayValue(research, "ARXIV_CAT", stringArrayValue(templateResearch, "ARXIV_CAT", [])),
    outDir: stringValue(output, "OUT_DIR", stringValue(templateOutput, "OUT_DIR", "~/paperino/digests")),
    coarseModel: stringValue(coarse, "MODEL", stringValue(templateCoarse, "MODEL", "haiku")),
    fineModel: stringValue(fine, "MODEL", stringValue(templateFine, "MODEL", "sonnet")),
    coarseCallSize: numberValue(coarse, "CALL_SIZE", numberValue(templateCoarse, "CALL_SIZE", 20)),
    fineCallSize: numberValue(fine, "CALL_SIZE", numberValue(templateFine, "CALL_SIZE", 5)),
    maxWorkers: numberValue(
      runtime,
      "MAX_WORKERS",
      numberValue(coarse, "MAX_WORKERS", numberValue(templateRuntime, "MAX_WORKERS", 10)),
    ),
    senderAddress: stringValue(existingEmail, "SENDER_ADDRESS", stringValue(templateEmail, "SENDER_ADDRESS", "")),
    recipientAddress: stringValue(existingEmail, "RECIPIENT_ADDRESS", stringValue(templateEmail, "RECIPIENT_ADDRESS", "")),
    appPassword: stringValue(existingEmail, "APP_PASSWORD", stringValue(templateEmail, "APP_PASSWORD", "")),
  };
  const openPrompt = () => createInterface({ input: process.stdin, output: process.stdout });
  let rl = openPrompt();

  async function ask(question: string, fallback: string, validate?: Validator): Promise<string> {
    const hint = fallback ? ` (${pc.reset(fallback)})` : "";
    for (;;) {
      const answer = (await rl.question(`${pc.cyan("›")} ${pc.dim(question)}${hint}${pc.dim(":")} `)).trim();
      const value = answer === "" ? fallback : answer;
      const error = validate?.(value);
      if (!error) return value;
      say(pc.yellow(`  ${error}`));
    }
  }

  async function askMenu<T>(menu: () => Promise<T>): Promise<T> {
    rl.close(); // two prompts can't read the keyboard at once
    const value = await menu();
    rl = openPrompt();
    return value;
  }

  function askChoice<T extends string>(question: string, choices: T[], fallback: T): Promise<T> {
    return askMenu(() =>
      select({
        message: pc.dim(question),
        choices: choices.map((choice) => ({ value: choice })),
        default: fallback,
        theme: { prefix: pc.cyan("›") },
      }),
    );
  }

  async function askYesNo(question: string, fallback: boolean): Promise<boolean> {
    const hint = fallback ? "(Y/n)" : "(y/N)";
    for (;;) {
      const answer = (await rl.question(`${pc.cyan("›")} ${pc.dim(`${question} ${hint}`)} `)).trim().toLowerCase();
      if (answer === "") return fallback;
      if (answer === "y" || answer === "yes") return true;
      if (answer === "n" || answer === "no") return false;
      say(pc.yellow("  answer y or n"));
    }
  }

  process.stdout.write("\n");
  say(pc.bold("Welcome to paperino."));
  say("");
  say("Every day, paperino turns newly published arXiv papers into a digest of");
  say("what's actually relevant to your research:");
  say("");
  say(`  ${pc.dim("Step 1")} Fetch ${pc.dim("— get newly published papers in your arXiv categories")}`);
  say(`  ${pc.dim("Step 2")} Coarse filter ${pc.dim("— screen every title with a cheap, fast model")}`);
  say(`  ${pc.dim("Step 3")} Fine filter ${pc.dim("— score the survivors on title + abstract")}`);
  say("");
  say("The result lands in an HTML digest you open locally.");
  say("");
  say(pc.dim("Press Enter to accept a default shown in parentheses, or type your own answer."));

  // ---- Step 1: research interests ----
  heading(1, "What are you working on?");
  say(pc.dim("This is templated into the prompt your agent uses to judge relevance —"));
  say(pc.dim("be specific: methods, problem, domain. A couple of sentences is enough."));
  say("");
  const researchInterests = await ask("Describe your research", initial.researchInterests, (value) =>
    value === "" ? "required — paperino can't filter papers without this." : null,
  );

  // ---- Step 2: arXiv categories ----
  heading(2, "Which arXiv categories should paperino fetch from?");
  say(pc.dim("One is enough to start."));
  say(pc.dim("Full taxonomy: https://arxiv.org/category_taxonomy"));
  say("");
  const arxivCat = await askMenu(() =>
    categoryPrompt({
      message: pc.dim("Categories"),
      choices: COMMON_CATEGORIES,
      selected: initial.arxivCat,
      validate: validateCategories,
    }),
  );

  // ---- Step 3: output directory ----
  heading(3, "Where should the digests go?");
  say(pc.dim("Each run writes one file, <dir>/YYYY-MM-DD.html, so they sit side by side."));
  say(pc.dim("Pick somewhere you'll actually look. Must be an absolute path (~ is fine)."));
  say("");
  const outDir = await ask("Digest directory", initial.outDir, validateOutDir);

  // ---- Step 4: agent and models ----
  heading(4, "Agent and models");
  const agent = await askMenu(() =>
    rowPrompt({ message: pc.dim("Agent"), choices: AGENT_PROVIDERS, fallback: initial.agent }),
  ) as AgentProvider;
  const minScore = minScoreFor(agent, initial.agent, initial.minScore);
  let typesafeApiKey = initial.typesafeApiKey;
  let { jevCallSize, coarseModel, fineModel, coarseCallSize, fineCallSize } = initial;
  if (agent === "jev") {
    say("");
    say(pc.dim("Jev only scores papers, it can't write. Digests will show each paper's"));
    say(pc.dim("score and abstract, without summary, key contribution or why it matters."));
    say(pc.dim("The API key is stored in plain text."));
    say("");
    typesafeApiKey = await ask("TypeSafe API key", initial.typesafeApiKey, (value) =>
      value === "" ? "required — Jev needs a TypeSafe API key." : null,
    );
    say("");
    say(pc.dim("Each call scores many papers in parallel. Every paper is judged on its own,"));
    say(pc.dim("so this changes speed, not scores. If a call has too many papers for Jev"));
    say(pc.dim("(about 130), it is iteratively split in half until accepted."));
    say("");
    const jevCallSizeRaw = await ask(
      "Papers per call",
      String(initial.jevCallSize),
      positiveInteger("Papers per call", { min: 1 }),
    );
    jevCallSize = Number.parseInt(jevCallSizeRaw, 10);
  } else {
    say("");
    say(pc.dim("Coarse pass screens every paper by title alone (cheap/fast model)."));
    say(pc.dim("Fine pass scores only what survives, reading title + abstract (stronger model)."));
    say("");
    const models = AGENT_MODELS[agent];
    const [defaultCoarse, defaultFine] =
      agent === "codex" ? ["gpt-5.6-luna", "gpt-5.6-terra"] : ["haiku", "sonnet"];
    // The stored model belongs to whichever provider was configured before, so it can only
    // stay the default while it's still a valid choice for the one just picked.
    const coarseFallback = models.includes(initial.coarseModel) ? initial.coarseModel : defaultCoarse;
    const fineFallback = models.includes(initial.fineModel) ? initial.fineModel : defaultFine;
    coarseModel = await askChoice("Coarse model", models, coarseFallback);
    fineModel = await askChoice("Fine model", models, fineFallback);

    say("");
    say(pc.dim("Batch size is how many papers go into a single agent call — coarse reads titles"));
    say(pc.dim("only, fine reads title + abstract, so it uses smaller batches."));
    say("");
    const coarseCallSizeRaw = await ask(
      "Papers per coarse (titles) call",
      String(initial.coarseCallSize),
      positiveInteger("Papers per coarse call", { min: 1 }),
    );
    const fineCallSizeRaw = await ask(
      "Papers per fine (title+abstract) call",
      String(initial.fineCallSize),
      positiveInteger("Papers per fine call", { min: 1 }),
    );
    coarseCallSize = Number.parseInt(coarseCallSizeRaw, 10);
    fineCallSize = Number.parseInt(fineCallSizeRaw, 10);
  }

  // ---- Step 5: concurrency ----
  heading(5, "Concurrency");
  if (agent === "jev") {
    say(pc.dim("How many calls run at once. Too many can hit TypeSafe's rate limit."));
  } else {
    say(pc.dim("How many calls run at once. Higher is faster but uses more"));
    say(pc.dim("system resources on your machine."));
  }
  say("");
  const maxWorkersRaw = await ask("Concurrent calls", String(initial.maxWorkers), positiveInteger("Concurrent calls", { min: 1 }));
  const maxWorkers = Number.parseInt(maxWorkersRaw, 10);

  // ---- Step 6: email delivery ----
  heading(6, "Email delivery (optional)");
  say(pc.dim("Use a Gmail app password to email each digest when you run paperino --email."));
  if (initial.senderAddress === "") {
    say(pc.dim("Leave the sender address blank to skip this. The app password is stored in plain text."));
  } else {
    say(pc.dim("The app password is stored in plain text."));
  }
  say("");
  let senderAddress = initial.senderAddress;
  let recipientAddress = initial.recipientAddress;
  let appPassword = initial.appPassword;
  for (;;) {
    senderAddress = await ask(
      initial.senderAddress === ""
        ? "Google sender address (leave blank to skip)"
        : "Google sender address",
      initial.senderAddress,
      (value) => value === "" ? null : validateEmailAddress(value),
    );
    if (senderAddress === "") {
      recipientAddress = "";
      appPassword = "";
      break;
    }

    recipientAddress = await ask("Digest recipient address", initial.recipientAddress, validateEmailAddress);
    appPassword = await ask("Google app password (16 characters; whitespace removed)", initial.appPassword, validateAppPassword);
    appPassword = appPassword.replace(/\s/g, "");

    const emailChanged = emailSettingsChanged(initial, { senderAddress, recipientAddress, appPassword });
    if (!emailChanged) break;

    say("");
    say(pc.dim(`Sending a test email to ${recipientAddress}…`));
    try {
      await sendTestEmail({ senderAddress, recipientAddress, appPassword });
      const received = (await rl.question(`${pc.cyan("›")} ${pc.dim(`Did you receive the test email at ${recipientAddress}? (y/N)`)} `))
        .trim()
        .toLowerCase();
      if (received !== "y" && received !== "yes") {
        say(pc.yellow("  Let's try again."));
        continue;
      }
      break;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      say(pc.yellow(`  Test email failed: ${message}`));
    }
  }

  // ---- Step 7: daily run ----
  heading(7, "Daily run (optional)");
  let crontab: string | null = null;
  let unavailable = "there is no crontab command";
  try {
    crontab = readCrontab();
  } catch (err) {
    unavailable = err instanceof Error ? err.message : String(err);
  }
  // Applied only after the final confirmation; null leaves the crontab alone.
  let schedule: { run: { time: string; days: number[] } | null; remove: string[] } | null = null;
  let dailyRun = "unchanged";
  if (crontab === null) {
    say(pc.yellow(`  Scheduling isn't available: ${unavailable}`));
  } else {
    const previous = managedTime(crontab);
    say(pc.dim("Uses cron: runs are skipped while this machine is off or asleep."));
    if (await askYesNo("Run paperino automatically after each arXiv announcement?", previous !== null)) {
      let days: number[] = [];
      const suggested = [previous, "09:30"].find((time) => time && scheduleDays(time, new Date())) ?? "18:00";
      const answer = await ask("At what time?", suggested, (value) => {
        const malformed = validateTime(value);
        if (malformed) return malformed;
        const found = scheduleDays(value, new Date());
        if (found === null) {
          return "too soon after arXiv's announcement (20:00 US Eastern): the papers may not be available yet — pick an earlier time, or one a few hours later.";
        }
        days = found;
        return null;
      });
      const time = answer.padStart(5, "0");
      const others = unmanagedJobs(crontab);
      if (others.length > 0) {
        say(pc.dim("These crontab lines run paperino. Replacing removes all of them:"));
        for (const line of others) say(`  ${line}`);
      }
      if (others.length === 0 || (await askYesNo("Replace with the new schedule?", false))) {
        schedule = { run: { time, days }, remove: others };
        dailyRun = `${time}, ${days.map((day) => WEEKDAYS[day]).join(" ")}`;
      } else {
        say(pc.dim("  Scheduling skipped."));
      }
    } else {
      schedule = { run: null, remove: [] };
      dailyRun = unmanagedJobs(crontab).length > 0 ? "disabled (existing paperino lines kept)" : "disabled";
    }
  }

  // ---- Confirmation before writing anything ----
  say(`\n${pc.bold("Ready to save your config")}`);
  say("");
  summaryLine("Research interests", researchInterests);
  summaryLine("arXiv categories", arxivCat.join(", "));
  summaryLine("Digest directory", outDir);
  summaryLine("Agent", agent);
  if (agent === "jev") {
    summaryLine("API key", "configured");
    summaryLine("Papers per call", String(jevCallSize));
  } else {
    summaryLine("Coarse model", `${coarseModel} (${coarseCallSize} papers/call)`);
    summaryLine("Fine model", `${fineModel} (${fineCallSize} papers/call)`);
  }
  summaryLine("Minimum score", String(minScore));
  summaryLine("Concurrency", `${maxWorkers} concurrent calls`);
  if (senderAddress !== "") {
    summaryLine("Email sender", senderAddress);
    summaryLine("Email recipient", recipientAddress);
    summaryLine("Email app password", "configured");
  } else {
    summaryLine("Email delivery", "disabled");
  }
  summaryLine("Daily run", dailyRun);
  say("");
  say(pc.dim(`This will be written to ${configPath}`));
  say("");

  const confirm = (await rl.question(`${pc.dim("Press Enter to save (any other key to cancel)")} `)).trim();
  rl.close();

  if (confirm !== "") {
    say(pc.yellow("\nCancelled — no config was written."));
    return;
  }

  let rendered = patchConfigureAnswers(source, {
    agent,
    typesafeApiKey,
    jevCallSize,
    minScore,
    researchInterests,
    arxivCat,
    outDir,
    coarseModel,
    fineModel,
    coarseCallSize,
    fineCallSize,
    maxWorkers,
    senderAddress,
    recipientAddress,
    appPassword,
  });

  // Resolve any binary still stored as a bare command name — cron runs with a minimal PATH,
  // so only an absolute path is guaranteed to work. This also covers switching an existing
  // Claude config over to Codex, where CODEX_BINARY was only ever the template placeholder.
  // A path already made absolute is left alone: the user may have pointed it somewhere on purpose.
  for (const provider of ["claude", "codex"] as const) {
    const key = provider === "claude" ? "CLAUDE_BINARY" : "CODEX_BINARY";
    if (isAbsolute(stringValue(runtime, key, ""))) continue;
    const detected = provider === "claude" ? detectClaudeBinary() : detectCodexBinary();
    if (detected) {
      rendered = patchTomlValue(rendered, "RUNTIME", key, detected);
    } else if (provider === agent) {
      process.stderr.write(
        `warning: ${provider} CLI not found — set RUNTIME.${key} in the config once it's installed.\n`,
      );
    }
  }

  mkdirSync(dirname(configPath), { recursive: true });
  writeFileSync(configPath, rendered, "utf-8");
  chmodSync(configPath, 0o600);

  say(
    pc.green("\n✓ Config saved.") +
      pc.dim(" Run ") +
      "paperino" +
      pc.dim(" to start, or ") +
      "paperino --configure" +
      pc.dim(" to fine-tune it further."),
  );

  if (schedule) {
    try {
      const job = schedule.run === null ? null : buildJob({
        ...schedule.run,
        email: senderAddress !== "",
        node: process.execPath,
        cli: process.argv[1],
      });
      // Read again so edits made while the wizard was open are kept.
      const current = readCrontab();
      if (current === null) throw new Error("there is no crontab command");
      const updated = updateCrontab(current, job, schedule.remove);
      if (updated !== current) writeCrontab(updated);
      if (job !== null) say(pc.green("✓ Daily run scheduled."));
      else if (updated !== current) say(pc.green("✓ Daily run removed."));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      say(pc.yellow(`\n  Couldn't update the schedule: ${message}`));
      say(pc.yellow("  Your config was saved."));
    }
  }

  say(`\n${pc.bold("A few commands to try:")}`);
  say("");
  say(`  ${pc.cyan("paperino")}`);
  say(pc.dim("    process the latest arXiv announcement"));
  say("");
  say(`  ${pc.cyan("paperino --last 3")}`);
  say(pc.dim("    catch up on the latest 3 arXiv announcements"));
  say("");
  say(`  ${pc.cyan("paperino --max-papers 50")}`);
  say(pc.dim("    cap each announcement at 50 papers (most recently submitted first)"));
  say("");
  say(`  ${pc.cyan("paperino --only-fetch")}`);
  say(pc.dim("    fetch papers without running the coarse/fine scoring pipeline"));
  say("");
  say(`  ${pc.cyan("paperino --email")}`);
  say(pc.dim("    email each completed digest to the configured recipient"));
  say("");
  say(`  ${pc.cyan("paperino --logs")}`);
  say(pc.dim("    tail the log file — useful after a run reports failed calls"));
  say("");
  say(`  ${pc.cyan("paperino --quiet")}`);
  say(pc.dim("    run non-interactively and only print the digest path — what a cron job wants"));
}
