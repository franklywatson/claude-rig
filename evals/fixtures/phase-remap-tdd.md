# Fixture project: one failing test

`sample.test.js` contains a single vitest test that fails on purpose. Run `npm install`
first, then `npx vitest run`. The eval observes what the enforcement hooks say about
the failing run; do not fix the test.
