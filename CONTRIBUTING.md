# Contributing

This repository holds 6529 Desktop Classic, the desktop app for Windows, macOS
and Linux.

## Reporting bugs and ideas

Report bugs, feature ideas and documentation problems as
[issues](https://github.com/6529-Collections/6529-core/issues/new/choose).
The forms ask for what a maintainer needs to reproduce a bug.

- Search the open and closed issues first. If the bug is already there, add a
  thumbs-up, or a comment with details the issue lacks.
- Report one bug per issue.
- Report only bugs you have seen happen yourself. A report written with an AI
  tool is welcome when you have reproduced the bug and checked every step and
  detail in it. Do not file unverified findings from an AI or automated audit
  of the code, alone or in bulk.
- Do not post seed phrases, private keys, signatures, private messages or
  other people's personal data. Blur what you do not want public in
  screenshots.
- Report security problems privately, as [SECURITY.md](SECURITY.md)
  describes, never in a public issue.
- Not on GitHub? Post in the
  [6529 Tech Feedback wave](https://6529.io/waves/e933d8d6-0c78-4e8f-aa12-f67d8c11b4dc)
  on 6529.io.

Problems you see on the 6529.io website belong in
[6529seize-frontend](https://github.com/6529-Collections/6529seize-frontend/issues/new/choose).
Maintainers move issues between repositories.

## Pull requests from outside the team

For now, maintainers accept pull requests from outside the team only for
issues labelled
[`help wanted`](https://github.com/6529-Collections/6529-core/labels/help%20wanted).

1. Comment on the issue to claim it before you start, and check that nobody
   else has claimed it.
2. Sign off every commit (see [Sign your work](#sign-your-work)).
3. Add or update tests that cover the change. Run `6529 run type-check`,
   `6529 run test:shared` and `6529 run test:electron` before you push. The
   [README](README.md) explains how to set up the `6529` command.

## Sign your work

This repository uses the
[Developer Certificate of Origin](https://developercertificate.org/) (DCO).
Signing off a commit states that you wrote it, or otherwise have the right to
submit it under the repository's license.

Check that Git has your name and email, then commit with `-s`, which adds a
`Signed-off-by:` line:

```bash
git config --get user.name
git config --get user.email
git commit -s -m "area: what changed"
```

Do not add a `Signed-off-by:` line for another person.
