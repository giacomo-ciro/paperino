import { score, TypeSafeClient, type TypeSafeClientConfig } from "@typesafe-ai/sdk";
import type { ScoringProgress } from "./scoring.js";
import type { Config, Paper } from "./types.js";

export const JEV_MODEL = "jev-1.16.0";

const RELEVANCE = score("How relevant is `paper` to the research project described in `project`?", [
  "The paper is not relevant to the project",
  "The paper studies a different problem in the same general area as the project",
  "The paper is tangentially related and may contain ideas or methods the project could reuse",
  "The paper is in the same domain, with complementary techniques or a useful baseline for the project",
  "The paper directly addresses the project's core problem or uses the same methods",
]);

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

/** Rate each paper in one call, setting coarse and score; failed calls stay unscored. */
export async function jevScoring(
  papers: Paper[],
  cfg: Config,
  client: TypeSafeClient,
  onProgress?: (progress: ScoringProgress) => void,
  onCallFailed?: (error: string) => void,
): Promise<void> {
  const pending = papers.filter((p) => p.coarse !== 0 && p.score === undefined);
  if (pending.length === 0) return;

  const total = pending.length;
  let done = 0;
  let scored = 0;
  let failed = 0;

  onProgress?.({ papersDone: 0, papersTotal: total, passed: 0, callsDone: 0, callsTotal: total, failed: 0 });

  const queue = pending.entries(); // shared by the workers
  async function worker(): Promise<void> {
    for (const [index, p] of queue) {
      try {
        const { answers } = await client.systemOne({
          state: { project: cfg.researchInterests, paper: { title: p.title, abstract: p.abstract } },
          questions: { relevance: RELEVANCE },
        });
        const level = answers.relevance.score;
        if (!Number.isFinite(level)) throw new Error("malformed output shape");
        // levels 0..4 -> 1..10, one decimal
        p.score = Math.round((1 + (9 * level) / 4) * 10) / 10;
        p.coarse = p.score < 3 ? 0 : 1;
        scored++;
      } catch (err) {
        p.coarse = 1;
        failed++;
        onCallFailed?.(
          `call ${index + 1}/${total} failed, 1 paper unscored: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      done++;
      onProgress?.({ papersDone: done, papersTotal: total, passed: scored, callsDone: done, callsTotal: total, failed });
    }
  }

  await Promise.all(Array.from({ length: Math.min(cfg.coarse.maxWorkers, total) }, worker));
}
