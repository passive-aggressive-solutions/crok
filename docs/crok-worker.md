# CROK worker

Heavy work runs in `crok-worker`, not in the web process. Phase 1 is the estimating workbook commit. Proposal PDFs, OCR, and model calls are named queues only. They are not running yet.

The queue is pg-boss. It creates its own tables in the shop database the first time the worker starts. CROK's migration `0198_worker_pulse.sql` is only the heartbeat row the web reads. Manufacturing notices are a sweep on the same worker. A closed Manufacture module delivers nothing.

## Install

Use the same environment file as the web service. Do not put the database location on the command line, in a unit drop-in argument, or in the journal.

```
sudo cp ops/crok-worker.service /etc/systemd/system/crok-worker.service
sudo systemctl daemon-reload
sudo systemctl enable --now crok-worker
```

`EnvironmentFile=/etc/crok/crok.env` is the same file the web already uses. Set `CROK_IMPORT_WORKER=1` there when the worker should take workbook commits. Leave it unset and the web keeps doing the commit itself.

The unit caps the process at 2G of memory and one CPU, and restarts it if it stops.

## How a commit moves

The web still asks for the step-up grant before anything is queued. If the worker heartbeat is newer than 20 seconds, the web queues `workbook-commit` and the browser keeps polling. If the heartbeat is missing or old, that same request runs one commit step in the web process, as it does today. Undo stays on the web.
