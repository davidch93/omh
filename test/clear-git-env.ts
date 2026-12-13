// Preloaded before every test file (bunfig.toml). A git hook, or `git rebase --exec`, exports
// variables that point git at the repo running the tests, and every process a test starts inherits
// them. A test's `git init` or `git commit` in its temp directory would then land in this repo.
// These are the variables `git rev-parse --local-env-vars` lists.
const REPO_LOCAL = [
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_CONFIG",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
  "GIT_OBJECT_DIRECTORY",
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_GRAFT_FILE",
  "GIT_INDEX_FILE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_REPLACE_REF_BASE",
  "GIT_PREFIX",
  "GIT_SHALLOW_FILE",
  "GIT_COMMON_DIR",
];

for (const name of REPO_LOCAL) delete process.env[name];
