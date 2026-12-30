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
  jevCallSize: 100,
  coarse: { model: "haiku", callSize: 20, maxWorkers: 4, prompt: "" },
  fine: { model: "sonnet", callSize: 5, maxWorkers: 4, prompt: "" },
};

type Questions = Record<string, { instructions: { paper: { title: string } } }>;

function requestBody(init?: RequestInit): { model: string; state: unknown; questions: Questions } {
  return JSON.parse(String(init?.body));
}

/** A fetch that rates each question's paper by its title, or returns the given response for the whole call. */
function fakeFetch(respond: (titles: string[]) => number[] | Response | Promise<number[] | Response>) {
  return vi.fn(async (_url: string, init?: RequestInit) => {
    const questions = Object.entries(requestBody(init).questions);
    const result = await respond(questions.map(([, q]) => q.instructions.paper.title));
    if (result instanceof Response) return result;
    const answers = questions.map(([key], i) => [
      key,
      { type: "score", score: result[i], confidence: 1, legend: {}, probabilities: {} },
    ]);
    return Response.json({
      model: "jev-1.16.0",
      answers: Object.fromEntries(answers),
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  });
}

function tooLong(): Response {
  return Response.json({ detail: { error_type: "max_tokens_exceeded" } }, { status: 400 });
}

describe("jevScoring", () => {
  it("maps levels to 1-10 and drops scores below 3", async () => {
    const papers = [0, 1, 2, 3, 4].map((level) => paper(String(level)));
    const client = createJevClient(baseConfig, fakeFetch((titles) => titles.map((t) => Number(t.split(" ")[1]))));

    await jevScoring(papers, baseConfig, client);

    expect(papers.map((p) => p.score)).toEqual([1, 3.3, 5.5, 7.8, 10]);
    expect(papers.map((p) => p.coarse)).toEqual([0, 1, 1, 1, 1]);
  });

  it("sends the project once, with each paper in its own question", async () => {
    const fetch = fakeFetch(() => [2, 2]);

    await jevScoring([paper("a"), paper("b")], baseConfig, createJevClient(baseConfig, fetch));

    expect(fetch).toHaveBeenCalledTimes(1);
    const body = requestBody(fetch.mock.calls[0][1]);
    expect(body.model).toBe("jev-1.16.0");
    expect(body.state).toEqual({ project: baseConfig.researchInterests });
    expect(Object.values(body.questions).map((q) => q.instructions.paper)).toEqual([
      { title: "Title a", abstract: "Abstract a" },
      { title: "Title b", abstract: "Abstract b" },
    ]);
  });

  it("puts at most jevCallSize papers in a call", async () => {
    const cfg = { ...baseConfig, jevCallSize: 2 };
    const sizes: number[] = [];
    const fetch = fakeFetch((titles) => {
      sizes.push(titles.length);
      return titles.map(() => 4);
    });
    const papers = ["a", "b", "c", "d", "e"].map((id) => paper(id));

    await jevScoring(papers, cfg, createJevClient(cfg, fetch));

    expect(sizes).toEqual([2, 2, 1]);
    expect(papers.every((p) => p.score === 10)).toBe(true);
  });

  it("splits a call that exceeds Jev's token limit, logging each split", async () => {
    const papers = [0, 1, 2, 3, 4].map((level) => paper(String(level)));
    const logged: string[] = [];
    let lastProgress: ScoringProgress | undefined;
    const fetch = fakeFetch((titles) =>
      titles.length > 2 ? tooLong() : titles.map((t) => Number(t.split(" ")[1])),
    );

    await jevScoring(
      papers,
      baseConfig,
      createJevClient(baseConfig, fetch),
      (p) => {
        lastProgress = p;
      },
      (e) => logged.push(e),
    );

    expect(papers.map((p) => p.score)).toEqual([1, 3.3, 5.5, 7.8, 10]);
    expect(logged).toEqual([
      "call 1/1 too big for Jev (5 papers), splitting in half",
      "call 1/1 too big for Jev (3 papers), splitting in half",
    ]);
    expect(lastProgress?.failed).toBe(0);
  });

  it("leaves a paper unscored when it exceeds the token limit on its own", async () => {
    const papers = [paper("a")];
    const fetch = fakeFetch(() => tooLong());

    await jevScoring(papers, baseConfig, createJevClient(baseConfig, fetch));

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(papers[0]).toMatchObject({ coarse: 1 });
    expect(papers[0].score).toBeUndefined();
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
    expect(lastProgress?.failed).toBe(1);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/^call 1\/1 failed, 2 papers unscored: .+/);
  });

  it("does not resend scored or dropped papers", async () => {
    const papers = [paper("a", { coarse: 1, score: 5 }), paper("b", { coarse: 0 }), paper("c", { coarse: 1 })];
    const fetch = fakeFetch((titles) => titles.map(() => 4));

    await jevScoring(papers, baseConfig, createJevClient(baseConfig, fetch));

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(papers.map((p) => p.score)).toEqual([5, undefined, 10]);
  });

  it("never exceeds maxWorkers concurrent calls", async () => {
    const cfg = { ...baseConfig, jevCallSize: 1, coarse: { ...baseConfig.coarse, maxWorkers: 2 } };
    const papers = ["a", "b", "c", "d", "e", "f"].map((id) => paper(id));
    let active = 0;
    let peak = 0;
    const fetch = fakeFetch(async () => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return [2];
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
          : [4],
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

  it("keeps the good scores when a response misses one", async () => {
    const papers = [paper("a"), paper("b")];
    const failures: string[] = [];
    let lastProgress: ScoringProgress | undefined;
    const client = createJevClient(baseConfig, fakeFetch(() => [4])); // no score for the second paper

    await jevScoring(
      papers,
      baseConfig,
      client,
      (p) => {
        lastProgress = p;
      },
      (e) => failures.push(e),
    );

    expect(papers.map((p) => p.score)).toEqual([10, undefined]);
    expect(papers.map((p) => p.coarse)).toEqual([1, 1]);
    expect(lastProgress).toMatchObject({ papersDone: 2, passed: 1, failed: 1 });
    expect(failures).toEqual(["call 1/1 failed, 1 paper unscored: malformed output shape"]);
  });
});
