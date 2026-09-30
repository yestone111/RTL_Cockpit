// VHDL Monarch 高亮（v1.5 修 2：Monaco 不内置 VHDL，自写 tokenizer）

import type * as monacoNs from 'monaco-editor'

export const vhdlLanguage: monacoNs.languages.IMonarchLanguage = {
  defaultToken: '',
  ignoreCase: true,
  keywords: [
    'entity', 'architecture', 'is', 'begin', 'end', 'port', 'generic', 'signal',
    'variable', 'constant', 'type', 'subtype', 'process', 'if', 'then', 'else',
    'elsif', 'case', 'when', 'loop', 'for', 'while', 'wait', 'until', 'library',
    'use', 'component', 'configuration', 'package', 'body', 'map', 'in', 'out',
    'inout', 'buffer', 'downto', 'to', 'others', 'rising_edge', 'falling_edge',
    'report', 'assert', 'severity', 'generate', 'block', 'record', 'array',
    'function', 'procedure', 'return', 'of', 'on', 'open', 'shared', 'after',
    'alias', 'attribute', 'select', 'with', 'unaffected', 'next', 'exit', 'null',
  ],
  typeKeywords: [
    'std_logic', 'std_logic_vector', 'std_ulogic', 'signed', 'unsigned',
    'integer', 'natural', 'positive', 'boolean', 'bit', 'bit_vector', 'real',
    'time', 'string', 'character',
  ],
  operators: [
    'and', 'or', 'not', 'nand', 'nor', 'xor', 'xnor', 'mod', 'rem', 'abs',
    'sll', 'srl', 'sla', 'sra', 'rol', 'ror',
  ],
  symbols: /[=><!~?:&|+\-*/^%]+/,
  tokenizer: {
    root: [
      [/--.*$/, 'comment'],
      [/"([^"\\]|\\.)*"/, 'string'],
      [/'.'/, 'string'],
      [/\b\d+(\.\d+)?([eE][+-]?\d+)?\b/, 'number'],
      [/[bBoOxX]"[0-9a-fA-F_xXzZ]+"/, 'number.hex'],
      [/[a-zA-Z_]\w*/, {
        cases: {
          '@keywords': 'keyword',
          '@typeKeywords': 'type',
          '@operators': 'operator',
          '@default': 'identifier',
        },
      }],
      [/@symbols/, 'operator'],
      [/[;,.():]/, 'delimiter'],
    ],
  },
}

export const vhdlConf: monacoNs.languages.LanguageConfiguration = {
  comments: { lineComment: '--' },
  brackets: [['(', ')'], ['[', ']']],
  autoClosingPairs: [
    { open: '(', close: ')' },
    { open: '"', close: '"' },
    { open: '[', close: ']' },
  ],
}
