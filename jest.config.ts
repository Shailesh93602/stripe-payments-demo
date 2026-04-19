import type { Config } from "jest";

const config: Config = {
  preset: "ts-jest",
  testEnvironment: "node",
  rootDir: ".",
  testMatch: ["**/src/__tests__/**/*.test.ts"],
  collectCoverageFrom: [
    "src/**/*.ts",
    "legacy/**/*.ts",
    "!src/app.ts",
    "!src/express-for-tests.ts",
    "!legacy/express-server.ts",
  ],
  coverageThreshold: {
    global: { statements: 80, lines: 80, functions: 80, branches: 70 },
  },
  transform: {
    "^.+\\.tsx?$": [
      "ts-jest",
      {
        tsconfig: "tsconfig.test.json",
      },
    ],
  },
};

export default config;
