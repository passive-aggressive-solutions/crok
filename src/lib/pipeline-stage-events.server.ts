/**
 * Read and write pipeline_stage_events. Server-only.
 * The table is install-wide and forced to the install scope (migration 0278).
 */
import { withInstallScope } from "./shop-scope.ts";
import { instantIso } from "../../scripts/deploy-record-core.mjs";
import {
  STAGE_EVENT_PHASES,
  STAGE_EVENT_STAGES,
  type StageEvent,
  type StageEventPhase,
  type StageEventStage,
} from "./pipeline-stage-events.ts";

/** First post wins. A repeat of the same (sha, stage, run, phase) changes nothing. */
export async function storeStageEvent(event: StageEvent): Promise<"stored" | "duplicate"> {
  return withInstallScope(async (sql) => {
    const rows = await sql.query<{ id: string | number }>(
      `insert into pipeline_stage_events (sha, stage, phase, status, run, at, actor, note)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       on conflict (sha, stage, run, phase) do nothing
       returning id`,
      [
        event.sha,
        event.stage,
        event.phase,
        event.status,
        event.run,
        event.at,
        event.actor,
        event.note,
      ],
    );
    return rows.length ? "stored" : "duplicate";
  });
}

/** The latest events, newest first. A missing table (0278 not applied) reads as none. */
export async function loadStageEvents(limit = 400): Promise<StageEvent[]> {
  try {
    return await withInstallScope(async (sql) => {
      const rows = await sql.query<Record<string, unknown>>(
        `select sha, stage, phase, status, run, at, actor, note
         from pipeline_stage_events order by id desc limit $1`,
        [limit],
      );
      const out: StageEvent[] = [];
      for (const row of rows) {
        const stage = String(row.stage);
        const phase = String(row.phase);
        const at = instantIso(row.at);
        if (!at) continue;
        if (!(STAGE_EVENT_STAGES as readonly string[]).includes(stage)) continue;
        if (!(STAGE_EVENT_PHASES as readonly string[]).includes(phase)) continue;
        out.push({
          sha: String(row.sha),
          stage: stage as StageEventStage,
          phase: phase as StageEventPhase,
          status: row.status === "failed" ? "failed" : "ok",
          run: String(row.run ?? ""),
          at,
          actor: String(row.actor ?? ""),
          note: String(row.note ?? ""),
        });
      }
      return out;
    });
  } catch {
    return [];
  }
}
