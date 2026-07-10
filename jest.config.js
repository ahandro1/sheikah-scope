/** @type {import('jest').Config} */
// Unit tests run in plain Node (no Expo). We compile TS + the ESM-only
// `fast-png` package (and its ESM deps fflate/iobuffer) to CommonJS via ts-jest.
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/__tests__', '<rootDir>/src'],
  testMatch: ['**/__tests__/**/*.test.ts'],
  transform: {
    // Transform both our TS and the ESM .js from fast-png & friends.
    '^.+\\.(ts|tsx|js|jsx|mjs)$': [
      'ts-jest',
      {
        // Force CommonJS output so `require`-based Jest can load everything,
        // and allow JS files (fast-png ships compiled .js) through ts-jest.
        tsconfig: {
          module: 'CommonJS',
          moduleResolution: 'Bundler',
          target: 'ES2020',
          esModuleInterop: true,
          allowJs: true,
          strict: true,
          skipLibCheck: true,
          isolatedModules: true,
          rootDir: '.',
        },
      },
    ],
  },
  // By default Jest ignores node_modules for transforms. fast-png (and its
  // deps) are ESM-only, so they MUST be transformed. Un-ignore them.
  transformIgnorePatterns: ['node_modules/(?!(fast-png|fflate|iobuffer)/)'],
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json', 'node'],
};
