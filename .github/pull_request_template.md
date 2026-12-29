## What changes, and why

## How it was checked

- [ ] `npm run check` passes
- [ ] `npm run build && npm run test:e2e` passes, if the interface or the build changed
- [ ] New behaviour has a test; a fixed bug has a test that failed before
- [ ] A schema change comes with a migration (`npm run db:generate`)
- [ ] No secrets or personal data in the code, tests, logs or screenshots
