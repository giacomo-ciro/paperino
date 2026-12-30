import { render } from "@inquirer/testing";
import { describe, expect, it } from "vitest";
import { categoryPrompt } from "./category-prompt.js";

const CHOICES = [
  { code: "cs.CV", name: "Computer Vision" },
  { code: "cs.LG", name: "Machine Learning" },
];

function open(selected: string[] = []) {
  return render(categoryPrompt, {
    message: "Categories",
    choices: CHOICES,
    selected,
    validate: (codes: string[]) => (codes.length === 0 ? "pick one" : codes.includes("bad") ? "not a category" : null),
  });
}

describe("categoryPrompt", () => {
  it("ticks with space and ignores typing on a category", async () => {
    const { answer, events } = await open();
    events.type("xyz");
    events.keypress("space");
    events.keypress("enter");
    await expect(answer).resolves.toEqual(["cs.CV"]);
  });

  it("types into the last row, then moves away and back without losing the text", async () => {
    const { answer, events, getScreen } = await open();
    events.keypress("up"); // wraps to the last row
    events.type("cs.GR");
    events.keypress("up");
    events.keypress("space");
    events.keypress("down");
    events.type(", math.OC");
    expect(getScreen()).toContain("others (comma-separated): cs.GR, math.OC");
    events.keypress("enter");
    await expect(answer).resolves.toEqual(["cs.LG", "cs.GR", "math.OC"]);
  });

  it("starts from the saved categories, with unlisted ones editable in the last row", async () => {
    const { answer, events, getScreen } = await open(["cs.LG", "cs.GR"]);
    expect(getScreen()).toContain("others (comma-separated): cs.GR");
    events.keypress("up");
    for (let i = 0; i < "cs.GR".length; i++) events.keypress("backspace");
    events.keypress("enter");
    await expect(answer).resolves.toEqual(["cs.LG"]);
  });

  it("shows the problem on enter and keeps the text for fixing", async () => {
    const { answer, events, getScreen } = await open();
    events.keypress("enter");
    expect(getScreen()).toContain("pick one");
    events.keypress("up");
    events.type("bad");
    events.keypress("enter");
    expect(getScreen()).toContain("not a category");
    expect(getScreen()).toContain("others (comma-separated): bad");
    for (let i = 0; i < "bad".length; i++) events.keypress("backspace");
    expect(getScreen()).not.toContain("not a category");
    events.type("cs.CV, cs.CV");
    events.keypress("enter");
    await expect(answer).resolves.toEqual(["cs.CV"]);
  });
});
