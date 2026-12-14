# AGENTS.md

- Use conventional commits (`feat:`, `fix:`, `chore:` and so on). Pull request titles follow the same format.
- release-please owns `CHANGELOG.md`, the version in `package.json` and the tags. Do not edit them by hand.
- Never print or log a token or an `X-Api-Key` value. Error messages are fixed text.
- Do not add UI beyond the mockup `plans/261214-0001-software-factory-full-flow/mockups/paseo.html` in
  operator-master (screens 1 to 5).
- Code comments, test names and commit messages explain the reason directly. They do not name plan phases or
  review finding codes.
- Check before you push: `npm ci && npm run typecheck && npm test`.
