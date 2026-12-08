// ES-module-only packages behind realtime-modules' ./deck/fonts, ./deck/paint-pdf
// and ./deck/paint-png (the deck exports); jest.esm-transform.cjs makes them CommonJS.
const DECK_ESM_PACKAGES = ['fontkit', 'restructure', 'unicode-properties', 'unicode-trie', 'dfa', 'brotli', 'linebreak', 'png-js', 'pdfkit', '@noble'].join('|');

/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: 'node',
  // 25% keeps two concurrent local runs from hanging the dev box; CI sets JEST_MAX_WORKERS.
  maxWorkers: process.env.JEST_MAX_WORKERS || '25%',
  workerIdleMemoryLimit: '512MB',
  // Disables HTTP keep-alive so supertest never reuses a pooled socket across
  // its per-request listen/close port churn — see jest.setup.cjs for the full
  // root cause. Runs once per test file, before the framework loads.
  // jest.dev-mode.cjs sets INSECURE_DEV_MODE=true: the suite is a dev process.
  setupFiles: ['<rootDir>/jest.setup.cjs', '<rootDir>/jest.dev-mode.cjs'],
  // Binds ONE http.Server per test file for supertest to reuse, instead of
  // supertest's default of one listen/close per request. Must be
  // setupFilesAfterEnv (not setupFiles) because it registers beforeAll/afterAll.
  // See src/test-support/http.ts for the full root cause.
  // ACCESS_CONTRACT_STORE=memory|dynamo runs the Access suites against a real
  // AccessRowStore and checks the store round-trips after every test (ledger P-23).
  setupFilesAfterEnv: ['<rootDir>/src/test-support/jest-shared-server.ts',
    ...(process.env.ACCESS_CONTRACT_STORE ? ['<rootDir>/src/test-support/access-store-contract.ts'] : []),
    // RUNBOOK_CONTRACT_STORE=memory|dynamo does the same for runbooks and run reports.
    ...(process.env.RUNBOOK_CONTRACT_STORE ? ['<rootDir>/src/test-support/runbook-store-contract.ts'] : []),
    // DESIGN_REVIEW_CONTRACT_STORE=memory|dynamo does the same for design reviews.
    ...(process.env.DESIGN_REVIEW_CONTRACT_STORE ? ['<rootDir>/src/test-support/design-review-store-contract.ts'] : [])],
  roots: ['<rootDir>/src'],
  testMatch: ['**/__tests__/**/*.test.ts'],
  transform: {
    '^.+\\.tsx?$': [
      'ts-jest',
      {
        tsconfig: './tsconfig.test.json',
      },
    ],
    [`/node_modules/(${DECK_ESM_PACKAGES})/.+\\.m?js$`]: '<rootDir>/jest.esm-transform.cjs',
  },
  transformIgnorePatterns: [`/node_modules/(?!(${DECK_ESM_PACKAGES})/)`, '\\.pnp\\.[^\\/]+$'],
  moduleFileExtensions: ['ts', 'tsx', 'js', 'json'],
  // Map .js imports (NodeNext style) to .ts sources so ts-jest can resolve them.
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
};
