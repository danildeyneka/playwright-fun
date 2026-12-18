# Repository Guidelines

## Project Structure & Module Organization

This repository automates vacancy responses on hh.ru and zarplata.ru using
TypeScript and Playwright.

- `src/`: authentication checks, vacancy discovery, response handling, types,
  and small utilities.
- `scripts/`: site-specific launch and session-saving entry points;
  `scripts/shared/` contains shared orchestration.
- `params.ts`: search URLs, cover letter, title filters, and vacancy-hiding
  configuration.
- `bat/`: Windows launch helpers.
- `README.md`: user setup instructions. There is no dedicated asset or test
  directory currently.

## Build, Test, and Development Commands

Use Node.js 20+ as documented in the README.

- `npm install`: install dependencies.
- `npx playwright install`: install browser binaries.
- `npm run start` / `npm run start-zp`: run vacancy automation for the
  corresponding site.
- `npm run renew-cookie` / `npm run renew-cookie-zp`: save a login session, then
  automatically start automation.
- `npm run init` / `npm run init-zp`: install browsers and run the session/setup
  workflow, including automation.
- `npx tsc --noEmit`: check the configured TypeScript project. Its current root
  include is `*.ts`; this does not guarantee checking every file under `src/`
  and `scripts/`.

There are no configured build, test, lint, or formatting scripts.

## Coding Style & Naming Conventions

Follow adjacent code: tabs for indentation, single-quoted strings, camelCase
functions and variables, PascalCase types, and UPPER_SNAKE_CASE configuration
constants. Preserve local semicolon style. Use ES modules, explicit `.ts`
relative imports, and `import type` for type-only dependencies. Keep site
differences in the existing shared helpers and entry points.

## Testing Guidelines

Playwright currently drives automation; no automated test suite or coverage
threshold is configured. For changed critical behavior, add focused regression
coverage for successful responses, authentication failures, empty vacancy lists,
and relevant error paths. Use isolated fixtures or mocked pages so checks cannot
submit real applications. Record executed checks and any unverified scenarios in
the pull request.

## Commit & Pull Request Guidelines

Recent history uses concise `fix:` and `feat:` commit subjects. Continue that
convention. Pull requests should explain the behavior change, affected sites,
verification results, and any configuration changes; link an issue when
available. Include screenshots when browser behavior needs visual explanation.

## Security & Configuration

Keep `hh-state.json`, `zp-state.json`, and `.env` files private and ignored.
They may contain authenticated session data. Review `params.ts` before live
runs; launch and session-renewal commands can submit applications and hide
vacancies.
