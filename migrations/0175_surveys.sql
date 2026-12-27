-- Surveys. One shop, questions, an audience, and a window. Anonymous keeps the
-- answer tied to a person so they cannot answer twice, and the results query
-- does not return that person.

create table if not exists survey (
  id bigserial primary key,
  shop_id text not null,
  title text not null,
  anonymous boolean not null default false,
  audience text not null,
  audience_role text not null default '',
  audience_department text not null default '',
  open_at timestamptz not null,
  close_at timestamptz not null,
  created_by text not null,
  created_name text not null default '',
  created_at timestamptz not null default now(),
  check (audience in ('all', 'role', 'department', 'people')),
  check (close_at > open_at)
);

create index if not exists survey_shop_idx on survey (shop_id, open_at);

create table if not exists survey_question (
  id bigserial primary key,
  survey_id bigint not null references survey (id) on delete cascade,
  sort int not null,
  kind text not null,
  prompt text not null,
  options text not null default '[]',
  check (kind in ('choice', 'multi', 'rating', 'text'))
);

create index if not exists survey_question_survey_idx on survey_question (survey_id, sort);

create table if not exists survey_person (
  survey_id bigint not null references survey (id) on delete cascade,
  user_id text not null,
  primary key (survey_id, user_id)
);

create table if not exists survey_answer (
  survey_id bigint not null references survey (id) on delete cascade,
  question_id bigint not null references survey_question (id) on delete cascade,
  user_id text not null,
  value text not null default '',
  primary key (question_id, user_id)
);

create index if not exists survey_answer_survey_idx on survey_answer (survey_id);
