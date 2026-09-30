// monaco basic-languages 子路径导入的类型声明
declare module 'monaco-editor/esm/vs/basic-languages/systemverilog/systemverilog' {
  import type { languages } from 'monaco-editor'
  export const conf: languages.LanguageConfiguration
  export const language: languages.IMonarchLanguage
}
