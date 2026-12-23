# StudyEase

**[Open StudyEase](https://bsse23-060.github.io/StudyEase/)**

A newly implemented standalone offline study planner: add assignments and revision tasks with a due date, mark them done, filter by due/completed status and see upcoming workload. Tasks are kept in the browser's local storage only; no account, tracking, server or integrations exist. Use it on one trusted device; closing the browser or clearing its storage can remove tasks. Do not enter sensitive information.

This repository previously contained only a project title. The current browser implementation was added in December 2026 as a scoped new demo, not recovered from an earlier application.

## Run locally

Use `python -m http.server 8080` and open `http://localhost:8080/`. Node 20+ can test the core state logic with `node --test model.test.mjs`.
