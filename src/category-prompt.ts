import { createPrompt, isDownKey, isEnterKey, isSpaceKey, isUpKey, useKeypress, useState } from "@inquirer/core";
import pc from "picocolors";

const HIDE_CURSOR = "\x1b[?25l";
const SHOW_CURSOR = "\x1b[?25h";

interface CategoryPromptConfig {
  message: string;
  choices: { code: string; name: string }[];
  selected: string[];
  /** Returns an error string if invalid, or null if the codes are OK. */
  validate: (codes: string[]) => string | null;
}

/** Checklist whose last row is a text field for codes that aren't listed. */
export const categoryPrompt = createPrompt<string[], CategoryPromptConfig>((config, done) => {
  const { choices, selected, validate } = config;
  const othersRow = choices.length;
  const [row, setRow] = useState(0);
  const [ticked, setTicked] = useState(selected.filter((code) => choices.some((c) => c.code === code)));
  const [others, setOthers] = useState(selected.filter((code) => !choices.some((c) => c.code === code)).join(", "));
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);

  const codes = [...new Set([...ticked, ...others.split(",").map((s) => s.trim()).filter(Boolean)])];

  useKeypress((key, rl) => {
    // The terminal's own line buffer holds the text field: keep it filled only while on that row.
    const enterRow = (next: number) => {
      rl.clearLine(0);
      if (next === othersRow) rl.write(others);
      setRow(next);
    };

    if (isEnterKey(key)) {
      const problem = validate(codes);
      if (problem === null) {
        setSubmitted(true);
        done(codes);
      } else {
        setError(problem);
        enterRow(row);
      }
      return;
    }
    setError(null);
    if (isUpKey(key)) enterRow((row + othersRow) % (othersRow + 1));
    else if (isDownKey(key)) enterRow((row + 1) % (othersRow + 1));
    else if (row === othersRow) setOthers(rl.line);
    else {
      rl.clearLine(0);
      const { code } = choices[row];
      if (isSpaceKey(key)) setTicked(ticked.includes(code) ? ticked.filter((c) => c !== code) : [...ticked, code]);
    }
  });

  const title = `${pc.cyan("›")} ${config.message}`;
  if (submitted) return `${title} ${pc.cyan(codes.join(", "))}`;

  const pointer = (index: number) => (index === row ? pc.cyan("❯") : " ");
  const box = (on: boolean) => (on ? pc.green("◉") : "◯");
  const lines = choices.map(
    ({ code, name }, i) => `${pointer(i)}${box(ticked.includes(code))} ${code.padEnd(8)} ${pc.dim(`(${name})`)}`,
  );
  const cursor = row === othersRow ? SHOW_CURSOR : HIDE_CURSOR;
  const othersLine = `${cursor}${pointer(othersRow)}${box(others.trim() !== "")} others ${pc.dim("(comma-separated):")} ${others}`;
  const hint = pc.dim("↑↓ navigate • space select • ⏎ submit");
  return [[title, ...lines, othersLine].join("\n"), `${error ? `${pc.yellow(error)}\n` : ""}\n${hint}`];
});
