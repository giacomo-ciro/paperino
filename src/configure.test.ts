import { readFileSync } from "node:fs";
import { parse } from "smol-toml";
import { describe, expect, it } from "vitest";
import { emailSettingsChanged, minScoreFor, patchConfigureAnswers } from "./configure.js";

const templatePath = new URL("./bootstrap-config.toml", import.meta.url);

describe("patchConfigureAnswers", () => {
  it("changes only wizard fields, preserving comments and custom settings", () => {
    const source = readFileSync(templatePath, "utf-8")
      .replace("ARXIV_CAT = []", "ARXIV_CAT = [] # categories chosen for this project")
      .replace("MIN_SCORE = 6", "MIN_SCORE = 9 # keep this threshold")
      .replace("CALL_SIZE = 20 # papers per agent call", "CALL_SIZE = 20 # papers per agent call\nMAX_WORKERS = 2 # legacy")
      .replace("CALL_SIZE = 5 # papers per agent call", "CALL_SIZE = 5 # papers per agent call\nMAX_WORKERS = 3 # legacy")
      .replace('CACHE_DIR = "~/.paperino/cache"', 'CACHE_DIR = "/tmp/paperino-cache"')
      .replace("CALL_RETRIES = 1", "CALL_RETRIES = 3")
      .replace(
        "You are screening newly announced arXiv papers for relevance to a research project.",
        "Custom coarse prompt: {research_interests} {papers}",
      );

    const patched = patchConfigureAnswers(source, {
      agent: "codex",
      researchInterests: "point-cloud reconstruction",
      arxivCat: ["cs.CV"],
      outDir: "/tmp/digests",
      coarseModel: "haiku",
      fineModel: "sonnet",
      coarseCallSize: 30,
      fineCallSize: 6,
      maxWorkers: 4,
      typesafeApiKey: "",
      jevCallSize: 100,
      minScore: 9,
      senderAddress: "",
      recipientAddress: "",
      appPassword: "",
    });
    const config = parse(patched) as Record<string, unknown>;
    const research = config.RESEARCH as Record<string, unknown>;
    const output = config.OUTPUT as Record<string, unknown>;
    const runtime = config.RUNTIME as Record<string, unknown>;
    const stages = config.STAGES as Record<string, Record<string, unknown>>;

    expect(research).toMatchObject({
      ARXIV_CAT: ["cs.CV"],
      RESEARCH_INTERESTS: "point-cloud reconstruction",
      MIN_SCORE: 9,
    });
    expect(output).toMatchObject({ OUT_DIR: "/tmp/digests", CACHE_DIR: "/tmp/paperino-cache" });
    expect(runtime.CALL_RETRIES).toBe(3);
    expect(runtime.AGENT).toBe("codex");
    expect(stages.COARSE).toMatchObject({ CALL_SIZE: 30 });
    expect(stages.COARSE.PROMPT).toContain("Custom coarse prompt: {research_interests} {papers}");
    expect(stages.FINE).toMatchObject({ CALL_SIZE: 6 });
    expect((config.RUNTIME as Record<string, unknown>).MAX_WORKERS).toBe(4);
    expect(patched).not.toContain("# legacy");
    expect(patched).toContain("MIN_SCORE = 9 # keep this threshold");
    expect(patched).toMatch(/ARXIV_CAT = \[\s*"cs\.CV"\s*\] # categories chosen for this project/);
    expect(patched).toContain('CACHE_DIR = "/tmp/paperino-cache"');
    expect(patched).toContain("Custom coarse prompt: {research_interests} {papers}");
  });

  it("writes the jev agent and API key", () => {
    const patched = patchConfigureAnswers(readFileSync(templatePath, "utf-8"), {
      agent: "jev",
      typesafeApiKey: "ts-key",
      jevCallSize: 50,
      minScore: 5,
      researchInterests: "point-cloud reconstruction",
      arxivCat: ["cs.CV"],
      outDir: "/tmp/digests",
      coarseModel: "haiku",
      fineModel: "sonnet",
      coarseCallSize: 20,
      fineCallSize: 5,
      maxWorkers: 10,
      senderAddress: "",
      recipientAddress: "",
      appPassword: "",
    });
    const config = parse(patched) as Record<string, unknown>;

    expect(config.RUNTIME).toMatchObject({ AGENT: "jev", TYPESAFE_API_KEY: "ts-key", JEV_CALL_SIZE: 50 });
  });
});

describe("minScoreFor", () => {
  it("follows the agent's default when switching agents", () => {
    expect(minScoreFor("jev", "claude", 6)).toBe(5);
    expect(minScoreFor("codex", "jev", 5)).toBe(6);
  });

  it("keeps a custom score, and any score when the agent stays the same", () => {
    expect(minScoreFor("jev", "claude", 8)).toBe(8);
    expect(minScoreFor("jev", "jev", 6)).toBe(6);
    expect(minScoreFor("claude", "claude", 5)).toBe(5);
  });
});

describe("emailSettingsChanged", () => {
  const configured = {
    senderAddress: "sender@gmail.com",
    recipientAddress: "digest@example.com",
    appPassword: "abcdefghijklmnop",
  };

  it("does not require another test email when email settings are unchanged", () => {
    expect(emailSettingsChanged(configured, configured)).toBe(false);
  });

  it("requires a test email when an email setting changes", () => {
    expect(emailSettingsChanged(configured, { ...configured, recipientAddress: "other@example.com" })).toBe(true);
  });
});
