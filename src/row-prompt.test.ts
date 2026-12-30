import { render } from "@inquirer/testing";
import { describe, expect, it } from "vitest";
import { rowPrompt } from "./row-prompt.js";

const config = { message: "Agent", choices: ["claude", "codex", "jev"], fallback: "codex" };

describe("rowPrompt", () => {
  it("shows every choice on one row and accepts the fallback with enter", async () => {
    const { answer, events, getScreen } = await render(rowPrompt, config);
    expect(getScreen()).toContain("Agent [claude / codex / jev]");
    events.keypress("enter");
    await expect(answer).resolves.toBe("codex");
  });

  it("moves with left and right, wrapping at the ends", async () => {
    const { answer, events } = await render(rowPrompt, config);
    events.keypress("left");
    events.keypress("left");
    events.keypress("enter");
    await expect(answer).resolves.toBe("jev");

    const second = await render(rowPrompt, config);
    second.events.keypress("right");
    second.events.keypress("right");
    second.events.keypress("enter");
    await expect(second.answer).resolves.toBe("claude");
  });
});
