import { describe, expect, it, vi } from "vitest";
import { createJevClient, jevScoring } from "./jev.js";
import type { ScoringProgress } from "./scoring.js";
import type { Config, Paper } from "./types.js";

function paper(id: string, overrides: Partial<Paper> = {}): Paper {
  return {
    id,
    title: `Title ${id}`,
    abstract: `Abstract ${id}`,
    link: `https://arxiv.org/abs/${id}`,
    authors: [],
    categories: ["cs.CV"],
    published: "2026-01-05T14:00:00Z",
    journalRef: null,
    comment: null,
    ...overrides,
  };
}

const baseConfig: Config = {
  agent: "jev",
  typesafeApiKey: "test-key",
  claudeBinary: "claude",
  codexBinary: "codex",
  arxivCat: ["cs.CV"],
  researchInterests: "test interests",
  minScore: 6,
  cacheDir: "/tmp/cache",
  outDir: "/tmp/out",
  logFile: "/tmp/out/paperino.log",
  callTimeoutMs: 1000,
  callRetries: 1,
  coarse: { model: "haiku", callSize: 20, maxWorkers: 4, prompt: "" },
  fine: { model: "sonnet", callSize: 5, maxWorkers: 4, prompt: "" },
};

function success(level: number): Response {
  return Response.json({
    model: "jev-1.16.0",
    answers: { relevance: { type: "score", score: level, confidence: 1, legend: {}, probabilities: {} } },
    usage: { input_tokens: 1, output_tokens: 1 },
  });
}

/** A fetch that answers by the paper title found in the request body. */
function fakeFetch(respond: (title: string) => Response | Promise<Response>) {
  return vi.fn(async (_url: string, init?: RequestInit) =>
    respond((JSON.parse(String(init?.body)) as { state: { paper: { title: string } } }).state.paper.title),
  );
}

describe("jevScoring", () => {
  it("maps levels to 1-10 and drops scores below 3", async () => {
    const papers = [0, 1, 2, 3, 4].map((level) => paper(String(level)));
    const client = createJevClient(baseConfig, fakeFetch((title) => success(Number(title.split(" ")[1]))));

    await jevScoring(papers, baseConfig, client);

    expect(papers.map((p) => p.score)).toEqual([1, 3.3, 5.5, 7.8, 10]);
    expect(papers.map((p) => p.coarse)).toEqual([0, 1, 1, 1, 1]);
  });

  it("sends the project and one paper per call", async () => {
    const fetch = fakeFetch(() => success(2));

    await jevScoring([paper("a")], baseConfig, createJevClient(baseConfig, fetch));

    expect(fetch).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetch.mock.calls[0][1]?.body));
    expect(body.model).toBe("jev-1.16.0");
    expect(body.state).toEqual({
      project: baseConfig.researchInterests,
      paper: { title: "Title a", abstract: "Abstract a" },
    });
  });

  it("keeps papers unscored when calls fail", async () => {
    const papers = [paper("a"), paper("b")];
    const client = createJevClient(
      baseConfig,
      fakeFetch(() => Response.json({ error: "bad key" }, { status: 401 })),
    );

    let lastProgress: ScoringProgress | undefined;
    const failures: string[] = [];

    await jevScoring(
      papers,
      baseConfig,
      client,
      (p) => {
        lastProgress = p;
      },
      (err) => failures.push(err),
    );

    expect(papers.map((p) => p.coarse)).toEqual([1, 1]);
    expect(papers.map((p) => p.score)).toEqual([undefined, undefined]);
    expect(lastProgress?.failed).toBe(2);
    expect(failures).toHaveLength(2);
    expect(failures[0]).toMatch(/^call [12]\/2 failed, 1 paper unscored: .+/);
  });

  it("does not resend scored or dropped papers", async () => {
    const papers = [paper("a", { coarse: 1, score: 5 }), paper("b", { coarse: 0 }), paper("c", { coarse: 1 })];
    const fetch = fakeFetch(() => success(4));

    await jevScoring(papers, baseConfig, createJevClient(baseConfig, fetch));

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(papers.map((p) => p.score)).toEqual([5, undefined, 10]);
  });

  it("never exceeds maxWorkers concurrent calls", async () => {
    const cfg = { ...baseConfig, coarse: { ...baseConfig.coarse, maxWorkers: 2 } };
    const papers = ["a", "b", "c", "d", "e", "f"].map((id) => paper(id));
    let active = 0;
    let peak = 0;
    const fetch = fakeFetch(async () => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return success(2);
    });

    await jevScoring(papers, cfg, createJevClient(cfg, fetch));

    expect(fetch).toHaveBeenCalledTimes(6);
    expect(peak).toBe(2);
  });

  it("does not log to the console on retries", async () => {
    vi.stubEnv("TYPESAFE_LOG_LEVEL", "debug");
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    try {
      const papers = [paper("a")];
      let attempts = 0;
      const fetch = fakeFetch(() =>
        ++attempts === 1
          ? Response.json({ error: "slow down" }, { status: 429, headers: { "retry-after-ms": "1" } })
          : success(4),
      );

      await jevScoring(papers, baseConfig, createJevClient(baseConfig, fetch));

      expect(fetch).toHaveBeenCalledTimes(2);
      expect(papers[0].score).toBe(10);
      expect(info).not.toHaveBeenCalled();
      expect(debug).not.toHaveBeenCalled();
    } finally {
      info.mockRestore();
      debug.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("treats a response without a numeric score as a failed call", async () => {
    const papers = [paper("a")];
    const client = createJevClient(
      baseConfig,
      fakeFetch(() => Response.json({ model: "jev-1.16.0", answers: { relevance: { type: "score" } }, usage: {} })),
    );

    let lastProgress: ScoringProgress | undefined;

    await jevScoring(papers, baseConfig, client, (p) => {
      lastProgress = p;
    });

    expect(papers[0].coarse).toBe(1);
    expect(papers[0].score).toBeUndefined();
    expect(lastProgress?.failed).toBe(1);
  });
});
