# Renaming `drake` on Cloudflare

A plan, for approval. Nothing here has been run. Written 2026-12-24 from the live account, the repo
and Cloudflare's docs of that day.

## What still has the old name

| Resource | Now | Would be | Can it be renamed in place? |
| --- | --- | --- | --- |
| Worker | `drake` | `shipwith` | Yes. Cloudflare says the Worker keeps its ID |
| Container app (agents' computers) | default name, built from the Worker's name | the same one, pinned | Pin it, or a rename could create a second one |
| Workflow (runs) | `drake-agent-run` | `shipwith-agent-run` | No: a new name is a new, empty Workflow |
| D1 database | `drake` (about 360 KB) | `shipwith` | No rename in the docs: copy to a new one |
| R2 bucket (uploads) | `drake-files` | `shipwith-files` | No rename in the docs: copy to a new one |
| Old domain | `drake.ihusam.tech` | keep | Old CLIs, webhooks and links still use it |
| Google Cloud project | `drake-ihusam-core` | keep | Not Cloudflare, and its ID can't change |
| Accepted old names in code (`DRAKE_*`, `x-drake-*`, `drake_approve`) | | keep | They keep old installs working |

People never see the first five. The gain is a tidier dashboard, logs and docs.

## Recommendation

**Do step 1 (the Worker). Leave the Workflow, database and bucket alone.** The Worker is the name you
meet in the dashboard and logs, and it is the only one that doesn't need data moved. The other three
need the app paused while data is copied, for a name that appears in one config file.

## Step 0: rehearse

The docs promise that the ID survives a rename. They don't spell out what happens to Durable Object
data, secrets, custom domains, the container app or the Workflow. So first, on a throwaway Worker
with one of each: store something, rename it, deploy with the new name, and check that everything is
still there. If any of it isn't, stop: the answer is to keep the name. Delete the throwaway after.

## Step 1: the Worker

The danger is a deploy between the rename and the config change: `wrangler deploy` with the old name
would create a second, empty Worker called `drake` and could take the domains with it.

1. Prepare a PR: `name` becomes `shipwith`; `containers[0].name` is pinned to the name the
   container app has now (read it from the dashboard first). Let its checks pass.
2. Write down the live version ID and the list of secret names.
3. Turn off the `deploy` workflow, and check that no deploy is running.
4. Pick a quiet moment with no active runs. Rename the Worker in the dashboard (Settings).
5. Check before deploying: `/api/health`, sign in, an old chat's messages, a file, both domains, and
   that every secret name is still listed.
6. Merge the PR and turn `deploy` back on. It deploys to the renamed Worker.
7. Check again, plus one new run, one approval and one computer command.

**Undo:** rename it back to `drake`, revert the PR, deploy.

**What changes for good:** `drake.morrow-invitations.workers.dev` stops answering. The app's own
address and `drake.ihusam.tech` don't depend on it. Look for traffic on it in the logs before step 4;
anything still using it must move to `app.shipwith.si`.

## Step 2 (optional): Workflow, database, bucket

Only worth doing together, in one announced pause.

1. Ship a maintenance switch first. The app has none, and requests, the 15-minute cron, agents'
   alarms and running Workflows all write to the database. The copy is only right if all of them stop.
2. Copy the bucket ahead of time with Super Slurper (it can copy R2 to R2 and doesn't delete the source).
3. Pause. Wait until no run is active or waiting for approval: a run started on the old Workflow can't
   be resumed or cancelled through the new one.
4. `wrangler d1 export` the old database, import it into `shipwith`, and compare row counts per table.
   The migrations table must come across too, or the next deploy tries to apply all of them again.
5. Copy the files added since step 2, skipping existing ones. Compare counts.
6. Deploy the new names and IDs, check as in step 1, then end the pause.
7. Keep the old database and bucket for 30 days, untouched. Delete them only on a separate yes.

**Undo:** before the pause ends, deploy the old names; nothing is lost. After it ends, new data lives
only in the new places, so going back means copying it back.

**Lost either way:** the database's point-in-time history and the Workflow's past instances stay with
the old ones. Run history in the app comes from our own data and isn't affected.

## In the repo, when it happens

`apps/server/wrangler.jsonc` (and its `dev` names, which reset local data), `scripts/push-catalog.mjs`,
the setup commands in `README.md`, `scripts/thread.mjs`, and the note in `docs/TECHNICAL_DESIGN.md`.
`apps/temporal` also says `drake-temporal` and `drake-runs`. It isn't deployed on this account, so it can
be renamed freely, as long as anyone running their own bridge is told.

## Sources

- [Worker ID survives a rename](https://developers.cloudflare.com/workers/configuration/federated-credentials/oidc-identity/)
- [Moving Durable Objects between Workers](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/) (the fallback if renaming isn't an option: more deploys, and every secret entered again)
- [D1 export and import](https://developers.cloudflare.com/d1/best-practices/import-export-data/)
- [Super Slurper](https://developers.cloudflare.com/r2/data-migration/super-slurper/)
