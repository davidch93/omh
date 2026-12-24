// Preloaded before every test file (bunfig.toml), so a suite gives the same result wherever it runs.

// A git hook, or `git rebase --exec`, exports variables that point git at the repo running the tests,
// and every process a test starts inherits them. A test's `git init` or `git commit` in its temp
// directory would then land in this repo. These are the ones `git rev-parse --local-env-vars` lists.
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

// The developer's own git settings, such as an ignore file or a hooks folder, would change what git
// does in a test's repo, and their locale what it says.
process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.GIT_CONFIG_NOSYSTEM = "1";
process.env.LC_ALL = "C";
// Else git says it another way where the temp directory is a mount of its own.
process.env.GIT_DISCOVERY_ACROSS_FILESYSTEM = "1";
