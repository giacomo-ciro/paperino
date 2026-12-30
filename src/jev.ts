import { BadRequestError, score, TypeSafeClient, type TypeSafeClientConfig } from "@typesafe-ai/sdk";
import { groupForCalls, type ScoringProgress } from "./scoring.js";
import type { Config, Paper } from "./types.js";

export const JEV_MODEL = "jev-1.16.0";

const LEVELS = [
  "The paper is not relevant to the project",
  "The paper studies a different problem in the same general area as the project",
  "The paper is tangentially related and may contain ideas or methods the project could reuse",
  "The paper is in the same domain, with complementary techniques or a useful baseline for the project",
  "The paper directly addresses the project's core problem or uses the same methods",
] as const;

export function createJevClient(cfg: Config, fetch?: TypeSafeClientConfig["fetch"]): TypeSafeClient {
  return new TypeSafeClient({
    apiKey: cfg.typesafeApiKey,
    defaultModel: JEV_MODEL,
    timeout: cfg.callTimeoutMs,
    logLevel: "off", // SDK logs enabled through TYPESAFE_LOG_LEVEL would print over the progress display
    compression: false,
    fetch,
  });
}

/**
 * Rate papers 0..4 in one call, in order. Each paper is its own question, which Jev answers
 * without seeing the others. A call over the token limit is split in half.
 */
async function rate(
  papers: Paper[],
  project: string,
  client: TypeSafeClient,
  onSplit: (size: number) => void,
): Promise<(number | undefined)[]> {
  try {
    const { answers } = await client.systemOne({
      state: { project },
      questions: Object.fromEntries(
        papers.map(({ title, abstract }, i) => [
          `p${i}`,
          score(
            {
              question: "How relevant is `paper` to the research project described in `project`?",
              paper: { title, abstract },
            },
            LEVELS,
          ),
        ]),
      ),
    });
    return papers.map((_, i) => answers[`p${i}`]?.score);
  } catch (err) {
    const tooLong = err instanceof BadRequestError && err.message.includes("max_tokens_exceeded");
    if (!tooLong || papers.length === 1) throw err;
    onSplit(papers.length);
    const half = Math.ceil(papers.length / 2);
    return [
      ...(await rate(papers.slice(0, half), project, client, onSplit)),
      ...(await rate(papers.slice(half), project, client, onSplit)),
    ];
  }
}

/** Rate every paper, setting coarse and score; papers without an answer stay unscored. */
export async function jevScoring(
  papers: Paper[],
  cfg: Config,
  client: TypeSafeClient,
  onProgress?: (progress: ScoringProgress) => void,
  onCallFailed?: (error: string) => void,
): Promise<void> {
  const pending = papers.filter((p) => p.coarse !== 0 && p.score === undefined);
  if (pending.length === 0) return;

  const calls = groupForCalls(pending, cfg.jevCallSize);
  const totals = { papersTotal: pending.length, callsTotal: calls.length };
  let papersDone = 0;
  let callsDone = 0;
  let scored = 0;
  let failed = 0;

  onProgress?.({ ...totals, papersDone, passed: scored, callsDone, failed });

  const queue = calls.entries(); // shared by the workers
  async function worker(): Promise<void> {
    for (const [index, call] of queue) {
      let unscored = call.length;
      try {
        const levels = await rate(call, cfg.researchInterests, client, (size) =>
          onCallFailed?.(`call ${index + 1}/${calls.length} too big for Jev (${size} papers), splitting in half`),
        );
        for (const [i, p] of call.entries()) {
          const level = levels[i];
          if (level === undefined || !Number.isFinite(level)) continue;
          // levels 0..4 -> 1..10, one decimal
          p.score = Math.round((1 + (9 * level) / 4) * 10) / 10;
          p.coarse = p.score < 3 ? 0 : 1;
          scored++;
          unscored--;
        }
        if (unscored > 0) throw new Error("malformed output shape");
      } catch (err) {
        for (const p of call) p.coarse ??= 1;
        failed++;
        onCallFailed?.(
          `call ${index + 1}/${calls.length} failed, ${unscored} paper${unscored === 1 ? "" : "s"} unscored: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      papersDone += call.length;
      callsDone++;
      onProgress?.({ ...totals, papersDone, passed: scored, callsDone, failed });
    }
  }

  await Promise.all(Array.from({ length: Math.min(cfg.coarse.maxWorkers, calls.length) }, worker));
}
