import {
  NoticeError,
  audienceError,
  inAudience,
  type Audience,
  type AudienceSpec,
  type Query,
  type RosterPerson,
} from "./audience.ts";
import { assertModuleEdit, type ModuleCaller } from "./module-grant-core.ts";

export const QUESTION_KINDS = ["choice", "multi", "rating", "text"] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number];

export type QuestionInput = { kind: QuestionKind; prompt: string; options?: string[] };

export type SurveyInput = {
  title: string;
  anonymous: boolean;
  audience: Audience;
  role?: string;
  department?: string;
  people?: string[];
  openAt: string;
  closeAt: string;
  questions: QuestionInput[];
};

export type SurveyQuestion = { id: number; kind: QuestionKind; prompt: string; options: string[] };

export type SurveyCard = {
  id: number;
  title: string;
  anonymous: boolean;
  audience: Audience;
  role: string;
  department: string;
  openAt: string;
  closeAt: string;
  createdBy: string;
  createdName: string;
  mine: boolean;
  open: boolean;
  answered: boolean;
  questions: SurveyQuestion[];
};

export type AnswerInput = { questionId: number; value: string | string[] };

export type SurveyResults = {
  id: number;
  title: string;
  anonymous: boolean;
  responses: number;
  questions: ResultQuestion[];
};

type ResultQuestion = {
  id: number;
  kind: QuestionKind;
  prompt: string;
  options: string[];
  counts: { option: string; n: number; names: string[] }[];
  average: number | null;
  texts: { body: string; name: string }[];
};

const TITLE_MAX = 120;
const PROMPT_MAX = 240;
const OPTION_MAX = 80;
const TEXT_MAX = 2000;
const QUESTIONS_MAX = 20;
const OPTIONS_MAX = 12;

function clean(raw: unknown, max: number, label: string): string {
  const text = String(raw ?? "").replace(/\u0000/g, "").trim();
  if (!text) throw new NoticeError(`${label} is required.`);
  if (text.length > max) throw new NoticeError(`${label} is too long.`);
  return text;
}

function specOf(input: { audience: Audience; role?: string; department?: string; people?: string[] }): AudienceSpec {
  return {
    audience: input.audience,
    role: (input.role ?? "").trim(),
    department: (input.department ?? "").trim(),
    people: [...new Set((input.people ?? []).map((id) => id.trim()).filter(Boolean))],
  };
}

function optionsFor(kind: QuestionKind, raw: string[] | undefined): string[] {
  if (kind === "rating" || kind === "text") return [];
  const options = [...new Set((raw ?? []).map((o) => String(o).replace(/\u0000/g, "").trim()).filter(Boolean))];
  if (options.length < 2) throw new NoticeError("A choice question needs at least two options.");
  if (options.length > OPTIONS_MAX) throw new NoticeError("Too many options.");
  for (const option of options) {
    if (option.length > OPTION_MAX) throw new NoticeError("An option is too long.");
  }
  return options;
}

function windowOf(openAt: string, closeAt: string): { openAt: string; closeAt: string } {
  const open = new Date(openAt);
  const close = new Date(closeAt);
  if (Number.isNaN(open.getTime()) || Number.isNaN(close.getTime())) throw new NoticeError("Open and close need a date and time.");
  if (close.getTime() <= open.getTime()) throw new NoticeError("Close must be after open.");
  return { openAt: open.toISOString(), closeAt: close.toISOString() };
}

type SurveyRow = {
  id: number | string;
  title: string;
  anonymous: boolean;
  audience: Audience;
  audience_role: string;
  audience_department: string;
  open_at: string | Date;
  close_at: string | Date;
  created_by: string;
  created_name: string;
};

type QuestionRow = { id: number | string; survey_id: number | string; kind: QuestionKind; prompt: string; options: string };

const iso = (v: string | Date) => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());
const asBool = (v: unknown) => v === true || v === "t" || v === "true";

function parseOptions(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.map((x) => String(x)) : [];
  } catch {
    return [];
  }
}

export async function createSurvey(
  q: Query,
  shopId: string,
  userId: string,
  name: string,
  input: SurveyInput,
): Promise<{ id: number }> {
  const title = clean(input.title, TITLE_MAX, "Title");
  const spec = specOf(input);
  const why = audienceError(spec);
  if (why) throw new NoticeError(why);
  const span = windowOf(input.openAt, input.closeAt);
  if (!Array.isArray(input.questions) || input.questions.length === 0) throw new NoticeError("Add a question.");
  if (input.questions.length > QUESTIONS_MAX) throw new NoticeError("Too many questions.");
  const questions = input.questions.map((question) => {
    if (!QUESTION_KINDS.includes(question.kind)) throw new NoticeError("Unknown question type.");
    return {
      kind: question.kind,
      prompt: clean(question.prompt, PROMPT_MAX, "Question"),
      options: optionsFor(question.kind, question.options),
    };
  });
  const rows = await q<{ id: number | string }>(
    `insert into survey (shop_id, title, anonymous, audience, audience_role, audience_department, open_at, close_at, created_by, created_name)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
    [shopId, title, input.anonymous === true, spec.audience, spec.role, spec.department, span.openAt, span.closeAt, userId, name],
  );
  const id = Number(rows[0]?.id);
  for (let i = 0; i < questions.length; i++) {
    const question = questions[i]!;
    await q(
      `insert into survey_question (survey_id, sort, kind, prompt, options) values ($1, $2, $3, $4, $5)`,
      [id, i, question.kind, question.prompt, JSON.stringify(question.options)],
    );
  }
  for (const personId of spec.people) {
    await q(`insert into survey_person (survey_id, user_id) values ($1, $2) on conflict do nothing`, [id, personId]);
  }
  return { id };
}

/** Create is a survey write. View can read. Edit and admin can post. */
export async function createSurveyFor(
  me: ModuleCaller,
  q: Query,
  shopId: string,
  userId: string,
  name: string,
  input: SurveyInput,
): Promise<{ id: number }> {
  assertModuleEdit(me, "surveys", "Surveys");
  return createSurvey(q, shopId, userId, name, input);
}

async function peopleFor(q: Query, ids: number[]): Promise<Map<number, string[]>> {
  const map = new Map<number, string[]>();
  if (!ids.length) return map;
  const rows = await q<{ survey_id: number | string; user_id: string }>(
    `select survey_id, user_id from survey_person where survey_id = any($1::bigint[])`,
    [ids],
  );
  for (const row of rows) {
    const id = Number(row.survey_id);
    const list = map.get(id) ?? [];
    list.push(row.user_id);
    map.set(id, list);
  }
  return map;
}

function card(
  row: SurveyRow,
  questions: SurveyQuestion[],
  people: string[],
  userId: string,
  person: RosterPerson,
  answered: boolean,
  now: Date,
): SurveyCard | null {
  const spec: AudienceSpec = {
    audience: row.audience,
    role: row.audience_role,
    department: row.audience_department,
    people,
  };
  const mine = row.created_by === userId;
  if (!mine && !inAudience(person, spec)) return null;
  const openAt = iso(row.open_at);
  const closeAt = iso(row.close_at);
  const t = now.getTime();
  return {
    id: Number(row.id),
    title: row.title,
    anonymous: asBool(row.anonymous),
    audience: row.audience,
    role: row.audience_role,
    department: row.audience_department,
    openAt,
    closeAt,
    createdBy: row.created_by,
    createdName: row.created_name || "Someone",
    mine,
    open: t >= new Date(openAt).getTime() && t < new Date(closeAt).getTime(),
    answered,
    questions,
  };
}

export async function listSurveys(q: Query, shopId: string, userId: string, person: RosterPerson, now = new Date()): Promise<SurveyCard[]> {
  const rows = await q<SurveyRow>(
    `select id, title, anonymous, audience, audience_role, audience_department, open_at, close_at, created_by, created_name
     from survey where shop_id = $1 order by open_at desc, id desc`,
    [shopId],
  );
  if (!rows.length) return [];
  const ids = rows.map((row) => Number(row.id));
  const questions = await q<QuestionRow>(
    `select id, survey_id, kind, prompt, options from survey_question where survey_id = any($1::bigint[]) order by sort, id`,
    [ids],
  );
  const bySurvey = new Map<number, SurveyQuestion[]>();
  for (const question of questions) {
    const id = Number(question.survey_id);
    const list = bySurvey.get(id) ?? [];
    list.push({ id: Number(question.id), kind: question.kind, prompt: question.prompt, options: parseOptions(question.options) });
    bySurvey.set(id, list);
  }
  const people = await peopleFor(q, ids);
  const answeredRows = await q<{ survey_id: number | string }>(
    `select distinct survey_id from survey_answer where user_id = $1 and survey_id = any($2::bigint[])`,
    [userId, ids],
  );
  const answered = new Set(answeredRows.map((row) => Number(row.survey_id)));
  const out: SurveyCard[] = [];
  for (const row of rows) {
    const view = card(row, bySurvey.get(Number(row.id)) ?? [], people.get(Number(row.id)) ?? [], userId, person, answered.has(Number(row.id)), now);
    if (view) out.push(view);
  }
  return out;
}

function normalizeAnswer(question: SurveyQuestion, raw: string | string[]): string {
  if (question.kind === "text") return clean(Array.isArray(raw) ? raw[0] : raw, TEXT_MAX, "Answer");
  if (question.kind === "rating") {
    const n = Number(Array.isArray(raw) ? raw[0] : raw);
    if (!Number.isInteger(n) || n < 1 || n > 5) throw new NoticeError("Rating is 1 to 5.");
    return String(n);
  }
  if (question.kind === "choice") {
    const value = String(Array.isArray(raw) ? raw[0] : raw).trim();
    if (!question.options.includes(value)) throw new NoticeError("Pick one of the choices.");
    return value;
  }
  const picked = (Array.isArray(raw) ? raw : String(raw).split("\n")).map((v) => v.trim()).filter(Boolean);
  const unique = [...new Set(picked)];
  if (!unique.length) throw new NoticeError("Pick at least one choice.");
  for (const value of unique) {
    if (!question.options.includes(value)) throw new NoticeError("Pick from the choices.");
  }
  return JSON.stringify(unique);
}

export async function submitSurvey(q: Query, shopId: string, userId: string, person: RosterPerson, surveyId: number, answers: AnswerInput[], now = new Date()): Promise<void> {
  const cards = await listSurveys(q, shopId, userId, person, now);
  const survey = cards.find((item) => item.id === surveyId);
  if (!survey) throw new NoticeError("That survey is not open to you.");
  if (!inAudience(person, { audience: survey.audience, role: survey.role, department: survey.department, people: [] }) && survey.audience !== "people") {
    throw new NoticeError("That survey is not open to you.");
  }
  if (survey.audience === "people") {
    const allowed = await q<{ user_id: string }>(`select user_id from survey_person where survey_id = $1 and user_id = $2`, [surveyId, userId]);
    if (!allowed.length) throw new NoticeError("That survey is not open to you.");
  }
  if (!survey.open) throw new NoticeError("That survey is closed.");
  if (survey.answered) throw new NoticeError("You already answered.");
  const byId = new Map(survey.questions.map((question) => [question.id, question]));
  if (answers.length !== survey.questions.length) throw new NoticeError("Answer every question.");
  const seen = new Set<number>();
  const ready: { questionId: number; value: string }[] = [];
  for (const answer of answers) {
    const question = byId.get(answer.questionId);
    if (!question || seen.has(question.id)) throw new NoticeError("Answer every question.");
    seen.add(question.id);
    ready.push({ questionId: question.id, value: normalizeAnswer(question, answer.value) });
  }
  for (const answer of ready) {
    await q(
      `insert into survey_answer (survey_id, question_id, user_id, value) values ($1, $2, $3, $4)`,
      [surveyId, answer.questionId, userId, answer.value],
    );
  }
}

/** Answering stores a response. View can read the questions. Edit and admin can answer. */
export async function submitSurveyFor(
  me: ModuleCaller,
  q: Query,
  shopId: string,
  userId: string,
  person: RosterPerson,
  surveyId: number,
  answers: AnswerInput[],
  now = new Date(),
): Promise<void> {
  assertModuleEdit(me, "surveys", "Surveys");
  await submitSurvey(q, shopId, userId, person, surveyId, answers, now);
}

export async function surveyResults(q: Query, shopId: string, userId: string, person: RosterPerson, surveyId: number, now = new Date()): Promise<SurveyResults> {
  const cards = await listSurveys(q, shopId, userId, person, now);
  const survey = cards.find((item) => item.id === surveyId);
  if (!survey) throw new NoticeError("That survey is not yours to see.");
  const countRows = await q<{ n: number }>(`select count(distinct user_id)::int as n from survey_answer where survey_id = $1`, [surveyId]);
  const responses = Number(countRows[0]?.n ?? 0);
  const questions: ResultQuestion[] = [];
  for (const question of survey.questions) {
    if (survey.anonymous) {
      const values = await q<{ value: string }>(`select value from survey_answer where question_id = $1`, [question.id]);
      questions.push(tally(question, values.map((row) => ({ value: row.value, name: "" })), true));
    } else {
      const values = await q<{ value: string; name: string | null }>(
        `select a.value, e.name
         from survey_answer a
         left join employees e on e.shop_id = $2 and e.user_id = a.user_id
         where a.question_id = $1`,
        [question.id, shopId],
      );
      questions.push(tally(question, values.map((row) => ({ value: row.value, name: (row.name || "").trim() || "Someone" })), false));
    }
  }
  return { id: survey.id, title: survey.title, anonymous: survey.anonymous, responses, questions };
}

function tally(question: SurveyQuestion, rows: { value: string; name: string }[], anonymous: boolean): ResultQuestion {
  const base: ResultQuestion = { id: question.id, kind: question.kind, prompt: question.prompt, options: question.options, counts: [], average: null, texts: [] };
  if (question.kind === "text") {
    base.texts = rows.map((row) => (anonymous ? { body: row.value, name: "" } : { body: row.value, name: row.name }));
    return base;
  }
  if (question.kind === "rating") {
    const nums = rows.map((row) => Number(row.value)).filter((n) => Number.isFinite(n));
    base.average = nums.length ? Math.round((nums.reduce((s, n) => s + n, 0) / nums.length) * 10) / 10 : null;
    base.counts = [1, 2, 3, 4, 5].map((n) => ({
      option: String(n),
      n: nums.filter((v) => v === n).length,
      names: anonymous ? [] : rows.filter((row) => Number(row.value) === n).map((row) => row.name),
    }));
    return base;
  }
  const chosen = (row: { value: string }) => {
    if (question.kind === "choice") return [row.value];
    try {
      const parsed = JSON.parse(row.value) as unknown;
      return Array.isArray(parsed) ? parsed.map((x) => String(x)) : [];
    } catch {
      return [];
    }
  };
  base.counts = question.options.map((option) => {
    const who = rows.filter((row) => chosen(row).includes(option));
    return { option, n: who.length, names: anonymous ? [] : who.map((row) => row.name) };
  });
  return base;
}
