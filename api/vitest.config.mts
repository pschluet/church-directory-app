import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    setupFiles: ["./test/setup.ts"],
    // The database is created and migrated once, here, then copied per worker.
    globalSetup: ["./test/globalSetup.ts"],
    // Set explicitly because globalSetup makes one database per worker and needs
    // the number. Capped because each worker can hold nine connections (the
    // app's pool and the test helper's) and Postgres allows 100 by default.
    maxWorkers: Math.min(availableParallelism(), 8),
    // Injected here rather than read from a real .env so every test file sees
    // them before its top-level imports run -- db.ts / photos.ts / cognito.ts
    // read process.env at module load.
    env: {
      DB_HOST: "localhost",
      DB_PORT: "5432",
      DB_NAME: "directory_test",
      DB_USER: "postgres",
      DB_AUTH: "password",
      DB_PASSWORD: "postgres",
      // No AWS calls from tests: photos are presigned to local paths and
      // Cognito account creation is stubbed.
      PHOTO_STORAGE: "local",
      PUSH_MODE: "local",
      // Without this every suite that saves an address would call Google.
      GEOCODING_MODE: "local",
      // Pinned empty so no suite can ever start a real Claude session.
      CLAUDE_ROUTINE_ID: "",
      CLAUDE_ROUTINE_TOKEN: "",
      COGNITO_MODE: "local",
      EMAIL_MODE: "local",
      PHOTOS_BUCKET: "test-photos-bucket",
      USER_POOL_ID: "us-east-1_testpool",
      USER_POOL_CLIENT_ID: "test-client-id",
      AWS_REGION: "us-east-1",
      SITE_URL: "https://directory.test.example",
      FROM_EMAIL: "no-reply@test.example",
    },
  },
});
