import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { AudienceFields } from "@/components/audience-fields";
import { DeviceStamp } from "@/components/device-stamp";
import { Button } from "@/components/ui/button";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import type { Audience, RosterPerson } from "@/lib/audience";
import { localInputToIso, localInputValue } from "@/lib/notice-time";
import { addSurvey, answerSurvey, getSurveyResults, getSurveys } from "@/lib/surveys";
import type { QuestionKind, SurveyCard, SurveyResults } from "@/lib/surveys-core";
import { cn } from "@/lib/cn";

const TABS = [
  ["list", "Surveys"],
  ["new", "New"],
  ["results", "Results"],
] as const;

type Tab = (typeof TABS)[number][0];

type DraftQuestion = { kind: QuestionKind; prompt: string; options: string };

const emptyQuestion = (): DraftQuestion => ({ kind: "choice", prompt: "", options: "" });

export function SurveysDesk() {
  const [tab, setTab] = useState<Tab>("list");
  const q = useQuery({ queryKey: ["surveys"], queryFn: () => getSurveys() });
  const surveys = q.data?.surveys ?? [];
  const roster = q.data?.roster ?? [];
  const canEdit = q.data?.canEdit === true;
  const tabs = canEdit ? TABS : TABS.filter(([id]) => id !== "new");
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-testid="surveys-desk">
      <div className="flex shrink-0 flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="font-display text-lg font-semibold tracking-tight">Surveys</h1>
          <p className="text-xs text-muted">Questions for the shop. Anonymous answers hide names.</p>
          {q.data && !canEdit ? <p className="text-xs text-muted">View only</p> : null}
        </div>
        <div role="tablist" aria-label="Surveys" data-help="survey-tabs" className="flex gap-1">
          {tabs.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={cn(
                "h-8 rounded-t-sm border border-b-0 px-3 text-xs font-medium",
                tab === id ? "border-border bg-surface text-fg" : "border-transparent text-muted",
              )}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="mt-2 flex min-h-0 flex-1 flex-col overflow-hidden">
        {q.isPending ? <p className="text-sm text-muted">Loading…</p> : null}
        {q.isError ? <p className="text-sm text-danger">{q.error instanceof Error ? q.error.message : "Could not load surveys."}</p> : null}
        {tab === "list" || (tab === "new" && !canEdit) ? <SurveyList surveys={surveys} canEdit={canEdit} /> : null}
        {tab === "new" && canEdit ? <NewSurvey roster={roster} onCreated={() => setTab("list")} /> : null}
        {tab === "results" ? <Results surveys={surveys} /> : null}
      </div>
    </div>
  );
}

function SurveyList({ surveys, canEdit }: { surveys: SurveyCard[]; canEdit: boolean }) {
  const [openId, setOpenId] = useState<number | null>(null);
  const survey = surveys.find((item) => item.id === openId) ?? null;
  return (
    <div className="grid min-h-0 flex-1 gap-3 overflow-hidden md:grid-cols-[16rem_minmax(0,1fr)]">
      <ul className="min-h-0 space-y-1 overflow-y-auto">
        {surveys.length === 0 ? <li className="text-sm text-muted">No surveys for you yet.</li> : null}
        {surveys.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              className={cn("w-full rounded-sm border px-2 py-1.5 text-left text-sm", openId === item.id ? "border-border-strong bg-surface" : "border-border")}
              onClick={() => setOpenId(item.id)}
            >
              <span className="block font-medium">{item.title}</span>
              <span className="text-xs text-muted">
                {item.anonymous ? "Anonymous" : "Named"} · {item.open ? "Open" : "Closed"}
                {item.answered ? " · Answered" : ""}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <div className="min-h-0 overflow-y-auto">
        {survey ? <AnswerForm survey={survey} canEdit={canEdit} /> : <p className="text-sm text-muted">Pick a survey.</p>}
      </div>
    </div>
  );
}

function AnswerForm({ survey, canEdit }: { survey: SurveyCard; canEdit: boolean }) {
  const qc = useQueryClient();
  const [values, setValues] = useState<Record<number, string | string[]>>({});
  const save = useMutation({
    mutationFn: () =>
      answerSurvey({
        data: {
          surveyId: survey.id,
          answers: survey.questions.map((question) => ({ questionId: question.id, value: values[question.id] ?? (question.kind === "multi" ? [] : "") })),
        },
      }),
    onSuccess: () => {
      setValues({});
      void qc.invalidateQueries({ queryKey: ["surveys"] });
    },
  });
  return (
    <div>
      <h2 className="font-medium">{survey.title}</h2>
      <p className="text-xs text-muted">
        <DeviceStamp iso={survey.openAt} /> – <DeviceStamp iso={survey.closeAt} />
        {survey.anonymous ? " · Names are hidden" : ` · ${survey.createdName}`}
      </p>
      {survey.questions.map((question) => (
        <fieldset key={question.id} className="mt-3">
          <legend className="text-sm font-medium">{question.prompt}</legend>
          {question.kind === "choice"
            ? question.options.map((option) => (
                <label key={option} className="mt-1 flex items-center gap-2 text-sm">
                  <input type="radio" name={`q-${question.id}`} checked={values[question.id] === option} onChange={() => setValues({ ...values, [question.id]: option })} />
                  {option}
                </label>
              ))
            : null}
          {question.kind === "multi"
            ? question.options.map((option) => {
                const picked = Array.isArray(values[question.id]) ? (values[question.id] as string[]) : [];
                return (
                  <label key={option} className="mt-1 flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={picked.includes(option)}
                      onChange={(e) =>
                        setValues({
                          ...values,
                          [question.id]: e.target.checked ? [...picked, option] : picked.filter((item) => item !== option),
                        })
                      }
                    />
                    {option}
                  </label>
                );
              })
            : null}
          {question.kind === "rating" ? (
            <Select className="mt-1 max-w-32" value={String(values[question.id] ?? "")} onChange={(e) => setValues({ ...values, [question.id]: e.target.value })}>
              <option value="">1 to 5</option>
              {["1", "2", "3", "4", "5"].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </Select>
          ) : null}
          {question.kind === "text" ? (
            <Textarea className="mt-1" value={String(values[question.id] ?? "")} onChange={(e) => setValues({ ...values, [question.id]: e.target.value })} />
          ) : null}
        </fieldset>
      ))}
      {survey.open && !survey.answered && canEdit ? (
        <div className="sticky bottom-0 mt-3 border-t border-border bg-bg py-2">
          <Button type="button" onClick={() => save.mutate()} disabled={save.isPending}>
            Submit answers
          </Button>
          {save.isError ? <p className="mt-1 text-sm text-danger">{save.error instanceof Error ? save.error.message : "Could not submit."}</p> : null}
        </div>
      ) : (
        <p className="mt-3 text-sm text-muted">{survey.answered ? "You already answered." : "Closed."}</p>
      )}
    </div>
  );
}

function NewSurvey({ roster, onCreated }: { roster: RosterPerson[]; onCreated: () => void }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState("");
  const [anonymous, setAnonymous] = useState(false);
  const [audience, setAudience] = useState<Audience>("all");
  const [role, setRole] = useState("");
  const [department, setDepartment] = useState("");
  const [people, setPeople] = useState<string[]>([]);
  const [openAt, setOpenAt] = useState("");
  const [closeAt, setCloseAt] = useState("");
  const [questions, setQuestions] = useState<DraftQuestion[]>([emptyQuestion()]);
  useEffect(() => {
    const now = new Date();
    setOpenAt(localInputValue(now));
    setCloseAt(localInputValue(new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000)));
  }, []);
  const save = useMutation({
    mutationFn: () =>
      addSurvey({
        data: {
          title,
          anonymous,
          audience,
          role,
          department,
          people,
          openAt: localInputToIso(openAt) ?? openAt,
          closeAt: localInputToIso(closeAt) ?? closeAt,
          questions: questions.map((question) => ({
            kind: question.kind,
            prompt: question.prompt,
            options: question.options.split("\n"),
          })),
        },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["surveys"] });
      onCreated();
    },
  });
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
        <Label>
          Title
          <Input className="mt-1" value={title} onChange={(e) => setTitle(e.target.value)} />
        </Label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={anonymous} onChange={(e) => setAnonymous(e.target.checked)} />
          Anonymous. Results hide names.
        </label>
        <AudienceFields
          roster={roster}
          audience={audience}
          role={role}
          department={department}
          people={people}
          onAudience={setAudience}
          onRole={setRole}
          onDepartment={setDepartment}
          onPeople={setPeople}
        />
        <div className="grid gap-2 sm:grid-cols-2">
          <Label>
            Opens
            <Input className="mt-1" type="datetime-local" value={openAt} onChange={(e) => setOpenAt(e.target.value)} />
          </Label>
          <Label>
            Closes
            <Input className="mt-1" type="datetime-local" value={closeAt} onChange={(e) => setCloseAt(e.target.value)} />
          </Label>
        </div>
        {questions.map((question, index) => (
          <div key={index} className="rounded-sm border border-border p-2">
            <div className="grid gap-2 sm:grid-cols-[9rem_minmax(0,1fr)]">
              <Select
                value={question.kind}
                onChange={(e) => setQuestions(questions.map((item, i) => (i === index ? { ...item, kind: e.target.value as QuestionKind } : item)))}
              >
                <option value="choice">Choice</option>
                <option value="multi">Multi-choice</option>
                <option value="rating">Rating</option>
                <option value="text">Text</option>
              </Select>
              <Input
                value={question.prompt}
                placeholder="Question"
                onChange={(e) => setQuestions(questions.map((item, i) => (i === index ? { ...item, prompt: e.target.value } : item)))}
              />
            </div>
            {question.kind === "choice" || question.kind === "multi" ? (
              <Textarea
                className="mt-2"
                placeholder="One option per line"
                value={question.options}
                onChange={(e) => setQuestions(questions.map((item, i) => (i === index ? { ...item, options: e.target.value } : item)))}
              />
            ) : null}
          </div>
        ))}
        <Button type="button" variant="secondary" size="sm" onClick={() => setQuestions([...questions, emptyQuestion()])}>
          Add question
        </Button>
      </div>
      <div className="shrink-0 border-t border-border bg-bg py-2">
        <Button type="button" onClick={() => save.mutate()} disabled={save.isPending || !title.trim() || !openAt || !closeAt}>
          Create survey
        </Button>
        {save.isError ? <p className="mt-1 text-sm text-danger">{save.error instanceof Error ? save.error.message : "Could not create."}</p> : null}
      </div>
    </div>
  );
}

function Results({ surveys }: { surveys: SurveyCard[] }) {
  const [id, setId] = useState<number | null>(null);
  useEffect(() => {
    if (id == null && surveys[0]) setId(surveys[0].id);
  }, [id, surveys]);
  const q = useQuery({
    queryKey: ["survey-results", id],
    queryFn: () => getSurveyResults({ data: { surveyId: id! } }),
    enabled: id != null,
  });
  const data = q.data as SurveyResults | undefined;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <Label>
        Survey
        <Select className="mt-1 max-w-md" value={id ?? ""} onChange={(e) => setId(Number(e.target.value))}>
          {surveys.map((survey) => (
            <option key={survey.id} value={survey.id}>
              {survey.title}
            </option>
          ))}
        </Select>
      </Label>
      {data ? (
        <div className="mt-3 space-y-3">
          <p className="text-sm text-muted">
            {data.responses} {data.responses === 1 ? "response" : "responses"}
            {data.anonymous ? " · names hidden" : ""}
          </p>
          {data.questions.map((question) => (
            <section key={question.id}>
              <h3 className="text-sm font-medium">{question.prompt}</h3>
              {question.kind === "rating" ? <p className="text-sm text-muted">Average {question.average ?? "—"}</p> : null}
              {question.kind === "text"
                ? question.texts.map((row, index) => (
                    <p key={index} className="mt-1 text-sm">
                      {row.body}
                      {data.anonymous || !row.name ? "" : ` — ${row.name}`}
                    </p>
                  ))
                : question.counts.map((row) => (
                    <p key={row.option} className="text-sm">
                      {row.option}: {row.n}
                      {data.anonymous || row.names.length === 0 ? "" : ` (${row.names.join(", ")})`}
                    </p>
                  ))}
            </section>
          ))}
        </div>
      ) : null}
      {q.isError ? <p className="mt-2 text-sm text-danger">{q.error instanceof Error ? q.error.message : "Could not load results."}</p> : null}
    </div>
  );
}
