---

name: plant-breaks
description: Finds what a change's tests don't hold, by planting small breaks in copies of this checkout and running the tests that reach each one. Use it once new tests are green, when you review a PR's tests, when asked whether a test can fail or whether code is covered, and before you remove a test as redundant. It replaces a mutation script of your own, and never edits the checkout.
---

# Plant breaks

Write the breaks to a file outside the repo, one for each promise that the change makes:

```text
### packages/core/src/ship/judge.ts: a commit is reviewed twice
<<<<
  if (reviewOn(state, tree)) return undefined;
====
>>>>
### packages/core/src/ship/verdict.ts: the question lists too many defects
<<<<
QUESTION_ROWS = 7
====
QUESTION_ROWS = 12
>>>>
```

The first line has the path and what goes wrong. The old text, copied from the file with no escapes, must be there exactly once, and may be part of a line. Blocks with the same name are one break, for a slip that takes more than one edit. Then run it in the background. It takes about two minutes, and up to one more for each break that the closest tests miss:

```sh
bun .agents/skills/plant-breaks/scripts/plant.ts <file>
```

Each break runs alone on the tests that import its file, and if they miss it, alone on every other test that reaches it. With test paths after the file, only those run, in seconds: use that while you write one test.

## Pick breaks

Break what the code promises, as a wrong edit would: a condition that is dropped or turned round, a limit off by one, a case that falls through, state that is not reset, a sentence of a notice that is gone. Break the exact line that a test's name is about too, since a test can be named for a case and pass without it. Leave out what `tsc` would catch.

## Read the result

- **`caught`** names the first test that failed. Check that it is about this promise: one that fails by accident goes with the next refactor.
- **`SURVIVED`** means that `tsc` and every test that imports the file, directly or through others, passed with the break in, so it needs no second proof. It has one of three causes. A test is missing, so write it and run the break again. Or the code isn't needed, so take it out. Or the break changes nothing that anyone can see, so drop it.
- **`void`** says nothing about the tests: the text wasn't found once, or the code didn't load or compile. Correct the break.

**Before you remove a test**, delete it in the checkout and plant what it held. If that survives, it was the only cover, whatever the other tests are called.
