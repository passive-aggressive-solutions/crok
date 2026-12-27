-- 0155. Name the 4xx the job feed actually got, and allow one open fetch.
-- Workday answers 406 when a careers sitemap is requested as JSON. The
-- crawler asks for HTML and XML instead. The seeded career URLs stay.
-- A second Fetch now, the systemd timer, and the worker crontab all call
-- the same task. One unfinished recruit_feed_run is the lock. A run left
-- open for more than 3 hours is closed so a crash does not stall the feed.
-- 0154 is left as it shipped.

alter table recruit_feed_board drop constraint if exists recruit_feed_board_reason_chk;

do $$ begin
  alter table recruit_feed_board
    add constraint recruit_feed_board_reason_chk
    check (last_reason in (
      '',
      'http_403',
      'http_404',
      'http_406',
      'http_410',
      'http_429',
      'http_4xx',
      'http_5xx',
      'timeout',
      'robots',
      'blocked_host',
      'parse',
      'too_large'
    ));
exception when duplicate_object then null;
end $$;

create unique index if not exists recruit_feed_run_open_idx
  on recruit_feed_run ((1))
  where finished_at is null;
