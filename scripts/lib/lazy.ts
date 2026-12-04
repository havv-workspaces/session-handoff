// Lazy access to heavy Node builtins: hooks run on every tool call, so modules that the hot path never needs
// (child_process, crypto) are only loaded when a code path actually uses them.
export const childProcess = (): typeof import('node:child_process') => process.getBuiltinModule('node:child_process');
export const nodeCrypto = (): typeof import('node:crypto') => process.getBuiltinModule('node:crypto');
