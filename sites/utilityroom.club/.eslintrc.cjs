module.exports = {
  parser: '@typescript-eslint/parser',
  extends: [
    'airbnb',
    'plugin:@typescript-eslint/recommended',
    'plugin:react/recommended',
    'plugin:react-hooks/recommended',
    'plugin:prettier/recommended',
  ],
  plugins: ['react', '@typescript-eslint', 'react-hooks'],
  parserOptions: {
    project: './tsconfig.json',
  },
  rules: {
    'no-console': 'off',
    'consistent-return': 'off',
    'react/react-in-jsx-scope': 'off', // Not needed in Preact
    'react/jsx-uses-react': 'off', // Not needed in Preact
    'react/prop-types': 'off', // TypeScript handles this
    'react/jsx-filename-extension': 'off', // Allow JSX in .tsx files
    'react/no-unknown-property': [
      'error',
      {
        ignore: [
          'hx-post',
          'hx-target',
          'hx-swap',
          'hx-get',
          'hx-trigger',
          'hx-on-htmx-after-request',
          'hx-delete',
          'hx-confirm',
        ],
      },
    ],
    'import/no-unresolved': ['error', { ignore: ['^hono/'] }],
    'import/extensions': [
      'error',
      'ignorePackages',
      { ts: 'never', tsx: 'never' },
    ],
    'no-await-in-loop': 'off', // Allow await in loops for sequential operations
    'no-restricted-syntax': [
      'error',
      'ForInStatement',
      'LabeledStatement',
      'WithStatement',
    ], // Allow for...of
    'jsx-a11y/control-has-associated-label': [
      'error',
      {
        ignore: ['button'], // Allow buttons with aria-label
      },
    ],
  },
  settings: {
    react: {
      version: 'detect',
    },
    'import/resolver': {
      typescript: true,
    },
  },
  ignorePatterns: ['src/pwa-assets.ts'],
  overrides: [
    {
      files: ['**/*.test.ts', '**/*.test.tsx'],
      rules: {
        'import/no-extraneous-dependencies': [
          'error',
          { devDependencies: true },
        ],
      },
    },
  ],
}
