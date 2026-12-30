import { createPrompt, isEnterKey, useKeypress, useState } from "@inquirer/core";
import pc from "picocolors";

const HIDE_CURSOR = "\x1b[?25l";

interface RowPromptConfig {
  message: string;
  choices: string[];
  fallback: string;
}

/** Choices side by side on one row: left/right to move, enter to confirm. */
export const rowPrompt = createPrompt<string, RowPromptConfig>(({ message, choices, fallback }, done) => {
  const [active, setActive] = useState(Math.max(0, choices.indexOf(fallback)));
  const [submitted, setSubmitted] = useState(false);

  useKeypress((key, rl) => {
    rl.clearLine(0); // drop anything typed
    if (isEnterKey(key)) {
      setSubmitted(true);
      done(choices[active]);
    } else if (key.name === "left") setActive((active + choices.length - 1) % choices.length);
    else if (key.name === "right") setActive((active + 1) % choices.length);
  });

  const title = `${pc.cyan("›")} ${message}`;
  if (submitted) return `${title} ${pc.cyan(choices[active])}`;
  const row = choices.map((choice, i) => (i === active ? pc.cyan(choice) : choice)).join(" / ");
  return [`${title} [${row}]${HIDE_CURSOR}`, pc.dim("←→ navigate • ⏎ select")];
});
