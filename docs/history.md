---
help: ["malachite.dialog.restore-version"]
---

# History

While Malachite runs, a version of the hub is made once its files have been still for two minutes: a burst of edits is one version, not one per keystroke. A version is also made at once when you switch to another note or save explicitly, and when you Restore: what was not a version yet becomes one before the old one comes back, and the restore is a version too. Changes made while it is closed become one version ("Changes while Malachite was closed") the next time it opens. History shows the versions, newest first; Restore brings back one file, a folder or the whole hub, and keeps the current one too. A note's versions are in the Links panel ([Notes](notes.md), Links, backlinks and versions), with a switch there for the whole hub's. **Restore** on one shows first what it would change, as a diff of the version beside the copy now, read in **Unified** or **Split** view; for a folder or the whole hub it lists the files that change, each one to look at. **Restore this version** then brings them back; the current version stays in its versions, so you can come back to it. Versions made seconds apart by an older Malachite are grouped in the list as "3 rapid edits": open the group to see each of them, and to Restore any one.

The hub's `keep` setting (`90d`, `1y` or `always`) applies to the trash ([Notes](notes.md), The trash); for versions it is not applied yet: today every version is kept.

Underneath it is Git, kept outside the hub (`$PAPERBOAT_HOME/hubs/<id>/git/`), and the history travels with the hub as one file per machine (`.malachite/history/<machine>.bundle`). There is no Git folder inside a hub.

The hub's activity log is the Log page ([Notes](notes.md), The activity log); a sealed note is in [Notes](notes.md), Properties and sealing.

> [!note]
> Not written yet: the History pane.
