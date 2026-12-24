// Vitest injects the DB_*/AWS_* environment in vitest.config.mts, before any
// module reads process.env at import time. The one thing it cannot inject is
// which database to use, because that differs per worker: globalSetup.ts makes
// one for each, numbered the way Vitest numbers its workers (from 1). This runs
// before the test file's own imports, so db.ts and testDb.ts both see it.
process.env.DB_NAME = `${process.env.DB_NAME}_${process.env.VITEST_POOL_ID}`;

export {};
