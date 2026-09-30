// Monaco 接入（Vite ?worker；只用 editor worker，不带语言服务）
// 三语言：verilog（复用 systemverilog monarch）、systemverilog、vhdl（自写，修 2）

import * as monaco from 'monaco-editor'
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker'
import { language as svLanguage, conf as svConf } from 'monaco-editor/esm/vs/basic-languages/systemverilog/systemverilog'
import { vhdlLanguage, vhdlConf } from './vhdlMonarch'

let initialized = false

export function setupMonaco(): void {
  if (initialized) return
  initialized = true

  self.MonacoEnvironment = { getWorker: () => new editorWorker() }

  // Verilog：复用 SystemVerilog 的 monarch（SV 是 Verilog 超集）
  monaco.languages.register({ id: 'verilog', extensions: ['.v'], aliases: ['Verilog'] })
  monaco.languages.setMonarchTokensProvider('verilog', svLanguage as monaco.languages.IMonarchLanguage)
  monaco.languages.setLanguageConfiguration('verilog', svConf)

  // SystemVerilog
  if (!monaco.languages.getLanguages().some(l => l.id === 'systemverilog')) {
    monaco.languages.register({ id: 'systemverilog', extensions: ['.sv'], aliases: ['SystemVerilog'] })
  }
  monaco.languages.setMonarchTokensProvider('systemverilog', svLanguage as monaco.languages.IMonarchLanguage)
  monaco.languages.setLanguageConfiguration('systemverilog', svConf)

  // VHDL：自写 monarch（修 2）
  monaco.languages.register({ id: 'vhdl', extensions: ['.vhd', '.vhdl'], aliases: ['VHDL'] })
  monaco.languages.setMonarchTokensProvider('vhdl', vhdlLanguage)
  monaco.languages.setLanguageConfiguration('vhdl', vhdlConf)
}

export function languageOfFile(file: string): string {
  const ext = file.toLowerCase().split('.').pop() ?? ''
  if (ext === 'v') return 'verilog'
  if (ext === 'sv') return 'systemverilog'
  if (ext === 'vhd' || ext === 'vhdl') return 'vhdl'
  return 'plaintext'
}

export { monaco }
