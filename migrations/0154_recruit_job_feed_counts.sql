-- 0154. Honest job-feed counters, a short fetch reason, and the Vercel board.
-- Ashby's "vercel" board returns an empty job list. Vercel publishes on Greenhouse.
-- Existing installs pick that up here. 0153 is left as it first shipped.
-- Additive. last_expired stays and now counts only rows we actually expired
-- (left the source, or aged out). too_old is separate: fetched, not stored.

alter table recruit_feed_board add column if not exists last_too_old integer not null default 0;
alter table recruit_feed_board add column if not exists last_expired_missing integer not null default 0;
alter table recruit_feed_board add column if not exists last_expired_age integer not null default 0;
alter table recruit_feed_board add column if not exists last_reason text not null default '';

alter table recruit_feed_run add column if not exists too_old integer not null default 0;
alter table recruit_feed_run add column if not exists expired_missing integer not null default 0;
alter table recruit_feed_run add column if not exists expired_age integer not null default 0;

do $$ begin
  alter table recruit_feed_board
    add constraint recruit_feed_board_reason_chk
    check (last_reason in ('', 'http_404', 'http_4xx', 'http_5xx', 'timeout', 'robots', 'blocked_host', 'parse', 'too_large'));
exception when duplicate_object then null;
end $$;

update recruit_feed_board
   set enabled = false,
       updated_at = now()
 where source = 'ashby'
   and board_token = 'vercel';

insert into recruit_feed_board (source, board_token, employer_name, enabled)
values ('greenhouse', 'vercel', 'Vercel', true)
on conflict (source, board_token) do nothing;

-- jsonld is the schema.org JobPosting crawler. schema_org stays unused.
alter table recruit_feed_board drop constraint if exists recruit_feed_board_source_chk;
do $$ begin
  alter table recruit_feed_board
    add constraint recruit_feed_board_source_chk
    check (source in ('greenhouse', 'lever', 'ashby', 'usajobs', 'jsonld', 'schema_org', 'nlx'));
exception when duplicate_object then null;
end $$;

create table if not exists recruit_feed_settings (
  id integer primary key,
  priority_states text not null default 'KY,TN',
  constraint recruit_feed_settings_id_chk check (id = 1)
);

insert into recruit_feed_settings (id, priority_states)
values (1, 'KY,TN')
on conflict (id) do nothing;

-- KY/TN employers checked against the live public API on 2026-10-28.
-- Each row returned at least one listing the normalizer places in KY or TN.
-- ON CONFLICT DO NOTHING so a board an admin turned off stays off.
insert into recruit_feed_board (source, board_token, employer_name, enabled) values
  ('greenhouse', 'loenbro', 'Loenbro', true),
  ('greenhouse', 'enterprisesolutions', 'Enterprise Solutions', true),
  ('greenhouse', 'bertkeasp', 'Bertke Electric', true),
  ('greenhouse', 'dynamic-air-solutions', 'Dynamic Air Solutions', true),
  ('greenhouse', 'aec', 'Air Equipment Company', true),
  ('greenhouse', 'bmeasp', 'BME', true),
  ('greenhouse', 'ensafeinc', 'EnSafe', true),
  ('greenhouse', 'laskoproducts', 'Lasko Products', true),
  ('greenhouse', 'standardnuclearinc', 'Standard Nuclear', true),
  ('greenhouse', 'xai', 'xAI', true),
  ('greenhouse', 'nomnom', 'Nom Nom', true),
  ('greenhouse', 'avride', 'Avride', true),
  ('greenhouse', 'lathampool', 'Latham Pool', true),
  ('greenhouse', 'crescent', 'Crescent', true),
  ('greenhouse', 'waldensecurity', 'Walden Security', true),
  ('greenhouse', 'careerteam', 'Career Team', true),
  ('greenhouse', 'oklo', 'Oklo', true),
  ('greenhouse', 'kairospower', 'Kairos Power', true),
  ('greenhouse', 'brownhavenhomes', 'Brown Haven Homes', true),
  ('ashby', 'kunin', 'Kunin Technologies', true),
  ('ashby', 'hargrove', 'Hargrove', true),
  ('jsonld', 'https://faithtechnologies.wd1.myworkdayjobs.com/FTI_Electrician/siteMap.xml', 'Faith Technologies', true),
  ('jsonld', 'https://comfortsystemsusa.wd1.myworkdayjobs.com/Amteckcareers/siteMap.xml', 'Amteck', true),
  ('jsonld', 'https://comfortsystemsusa.wd1.myworkdayjobs.com/Corpcareers/siteMap.xml', 'Comfort Systems USA', true),
  ('jsonld', 'https://comfortsystemsusa.wd1.myworkdayjobs.com/EAScareers/siteMap.xml', 'Environmental Air Systems', true),
  ('jsonld', 'https://comfortsystemsusa.wd1.myworkdayjobs.com/SM_Lawrence/siteMap.xml', 'S.M. Lawrence', true),
  ('jsonld', 'https://comfortsystemsusa.wd1.myworkdayjobs.com/Ivey/siteMap.xml', 'Ivey Mechanical', true),
  ('jsonld', 'https://comfortsystemsusa.wd1.myworkdayjobs.com/CSUSAKY/siteMap.xml', 'Comfort Systems USA Kentucky', true)
on conflict (source, board_token) do nothing;
