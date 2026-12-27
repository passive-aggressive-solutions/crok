import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { AUDIENCES, NoticeError, loadRoster, personOr, type Query } from "@/lib/audience";
import { getSql, withTransaction } from "@/lib/db";
import { canOpenScreen, screenByNo } from "@/lib/screens";
import { assertModuleEdit, canEditModule } from "@/lib/module-grant-core";
import {
  QUESTION_KINDS,
  createSurveyFor,
  listSurveys,
  submitSurveyFor,
  surveyResults,
  type AnswerInput,
  type SurveyInput,
} from "@/lib/surveys-core";

const SCREEN = 1020;

async function gate(userId: string) {
  const me = await shopAccessFor(userId);
  const screen = screenByNo(SCREEN);
  if (!screen || !canOpenScreen(me, screen)) throw new Error("This screen is off for your role.");
  const shopId = await shopIdFor(userId);
  const sql = await getSql();
  const q: Query = (text, params) => sql.query(text, params ?? []);
  const roster = await loadRoster(q, shopId);
  const person = personOr(roster, userId, me.role);
  return { shopId, q, roster, person, name: person.name, me };
}

function friendly(err: unknown): never {
  if (err instanceof NoticeError) throw new Error(err.message);
  throw err;
}

function knownPeople(rosterIds: Set<string>, people: string[] | undefined): string[] {
  return (people ?? []).filter((id) => rosterIds.has(id));
}

const QuestionInput = z.object({
  kind: z.enum(QUESTION_KINDS),
  prompt: z.string(),
  options: z.array(z.string()).max(12).optional(),
});

export const getSurveys = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { shopId, q, person, roster, me } = await gate(context.userId);
    return { surveys: await listSurveys(q, shopId, context.userId, person), roster, canEdit: canEditModule(me, "surveys") };
  });

export const addSurvey = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      title: z.string(),
      anonymous: z.boolean(),
      audience: z.enum(AUDIENCES),
      role: z.string().optional(),
      department: z.string().optional(),
      people: z.array(z.string()).max(500).optional(),
      openAt: z.string(),
      closeAt: z.string(),
      questions: z.array(QuestionInput).max(20),
    }),
  )
  .handler(async ({ context, data }) => {
    const { shopId, roster, name, me } = await gate(context.userId);
    assertModuleEdit(me, "surveys", "Surveys");
    const input: SurveyInput = { ...data, people: knownPeople(new Set(roster.map((p) => p.userId)), data.people) };
    return withTransaction((tx) =>
      createSurveyFor(me, (text, params) => tx.query(text, params ?? []), shopId, context.userId, name, input),
    ).catch(friendly);
  });

export const answerSurvey = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      surveyId: z.number().int(),
      answers: z.array(z.object({ questionId: z.number().int(), value: z.union([z.string(), z.array(z.string())]) })).max(20),
    }),
  )
  .handler(async ({ context, data }) => {
    const { shopId, person, me } = await gate(context.userId);
    assertModuleEdit(me, "surveys", "Surveys");
    const answers: AnswerInput[] = data.answers;
    await withTransaction((tx) =>
      submitSurveyFor(me, (text, params) => tx.query(text, params ?? []), shopId, context.userId, person, data.surveyId, answers),
    ).catch(friendly);
    return { ok: true };
  });

export const getSurveyResults = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ surveyId: z.number().int() }))
  .handler(async ({ context, data }) => {
    const { shopId, q, person } = await gate(context.userId);
    return surveyResults(q, shopId, context.userId, person, data.surveyId).catch(friendly);
  });
