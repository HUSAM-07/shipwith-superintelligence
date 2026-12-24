# Renaming `drake` on Cloudflare

Done on 2026-12-24 (PRs #83, #84, #85). This is the record: what moved, what couldn't, and what to know
before renaming anything on Cloudflare again.

## What has which name now

| Resource | Before | Now | How |
| --- | --- | --- | --- |
| Worker | `drake` | `shipwith` | Renamed in place, same ID |
| Workflow (runs) | `drake-agent-run` | `shipwith-agent-run` | New, empty Workflow. No runs were in progress. The old one has since been deleted |
| D1 database | `drake` | `shipwith` | Copied while paused, compared, old one deleted |
| R2 bucket (uploads, computer backups) | `drake-files` | `shipwith-files` | Copied while paused, compared. The old bucket has since been deleted |
| Container app (agents' computers) | `drake-computer` | `drake-computer` | Can't be renamed, see below |
| Old domain | `drake.ihusam.tech` | kept | Old CLIs, webhooks and links still use it |
| Google Cloud project | `drake-ihusam-core` | kept | Not Cloudflare, and its ID can't change |
| Accepted old names in code (`DRAKE_*`, `x-drake-*`, `drake_approve`) | | kept | They keep old installs working |

`drake.morrow-invitations.workers.dev` no longer answers. It had one request in the six days before.

## What we learned

Tested first on a throwaway Worker with one of everything.

- **Renaming a Worker in place keeps** its ID, Durable Object data and alarms, secrets, custom domains, cron
  and past Workflow runs. The danger is a deploy that still has the old name: it would create a second,
  empty Worker. Rename first, then merge the config change straight away.
- **A container application can't be renamed.** The API answers "success" and ignores the new name. A deploy
  with another name fails with `DURABLE_OBJECT_ALREADY_HAS_APPLICATION` after the new code is live and before
  the Workflow is set up, which breaks runs. `containers[0].name` in `wrangler.jsonc` is pinned for this reason.
- **Don't copy R2 files through its S3 API.** It lowercases metadata names, and the app reads `accountId`
  to decide who may open a file. `src/pause.ts` copies through the bindings instead.
- **A D1 export can't be imported as is**: it lists rows before the tables they refer to. Create all tables,
  then insert rows (parents first), then indexes.
- **A changed cron takes minutes to start**, up to 15 according to Cloudflare. It was most of the pause.
- **A new version takes a little while to reach everyone.** Copy only once every request gets the pause answer.

## Doing something like it again

`PAUSED` (in `vars`) stops requests, alarms, sockets and the cron from writing. With a `FILES_NEXT` bucket bound,
the cron copies files there. Copy the database, compare every table and file, then deploy the new names without
`PAUSED`. Until that deploy, going back means deploying the old names.
