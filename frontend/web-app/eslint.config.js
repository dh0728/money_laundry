import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'
import { designEslintConfig } from './scripts/design-lint-plugin.mjs'

export default defineConfig([
  globalIgnores(['dist', 'storybook-static']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      globals: globals.browser,
    },
  },
  {
    // shadcn/ui 원본 파일은 variant·hook을 컴포넌트와 함께 내보낸다
    files: ['src/components/ui/**/*.tsx', 'src/components/data-table/**/*.tsx'],
    rules: { 'react-refresh/only-export-components': 'off' },
  },
  {
    // v24 시안의 자금 흐름 그래프를 동작 그대로 옮긴 파일이다. 시안의 lint 기준으로 만들어져 아래 규칙만 예외로 둔다.
    // 고칠 때는 v24 동작(시간순 재생·hop·소유주별 보기·상세 패널)을 화면에서 다시 확인한다.
    files: ['src/features/graph/0.24.0/**/*.tsx'],
    rules: {
      'react-refresh/only-export-components': 'off',
      'react-hooks/refs': 'off',
      'react-hooks/set-state-in-effect': 'off',
      'react-hooks/exhaustive-deps': 'off',
    },
  },
  {
    // .js·.jsx는 디자인 규칙만 검사한다. 파일 안의 react-hooks 주석이 가리키는 규칙 정의만 등록한다.
    files: ['src/**/*.{js,jsx}'],
    ignores: ['src/test/**', 'src/mocks/**', '**/*.test.*', '**/*.stories.*'],
    plugins: { 'react-hooks': reactHooks },
  },
  // 디자인 규칙 트리를 편집 중에 표시하고, 커밋 전 lint:design에서 전체 상한을 검사한다.
  ...designEslintConfig,
])
