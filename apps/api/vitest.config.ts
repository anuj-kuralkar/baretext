import { defineProject } from "vitest/config";

export default defineProject({
  root: import.meta.dirname,
  test: {
    name: "api-unit",
    include: ["src/**/*.test.ts"],
    // Override unconditionally so unit tests never inherit real credentials
    // from the developer's shell or a loaded .env file.
    env: {
      DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/baretext",
      // The Realtime SDK validates the format (nrt_live_1 + base64url of 32
      // bytes), so this is an all-zero test key, not a real credential.
      NEON_REALTIME_SECRET: `nrt_live_1${"A".repeat(43)}`,
      GITHUB_CLIENT_ID: "test-github-client-id",
      GITHUB_CLIENT_SECRET: "test-github-client-secret",
      GOOGLE_CLIENT_ID: "test-google-client-id",
      GOOGLE_CLIENT_SECRET: "test-google-client-secret",
      BETTER_AUTH_URL: "http://localhost:8080",
      BETTER_AUTH_SECRET: "test-better-auth-secret-000000000000000000",
      UPSTASH_REDIS_REST_URL: "https://localhost",
      UPSTASH_REDIS_REST_TOKEN: "test-redis-token",
      ELECTRIC_URL: "http://localhost:3001",
      WEB_URL: "http://localhost:3000",
      RESEND_API_KEY: "re_test_dummy_key",
      AUTH_SENDER_EMAIL: "Baretext <ci@example.com>",
      VERCEL_ENV: "development",
    },
    restoreMocks: true,
    unstubEnvs: true,
  },
});
