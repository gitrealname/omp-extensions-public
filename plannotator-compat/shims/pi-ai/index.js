// omp shim for @earendil-works/pi-ai: fork surface + Type builder from omptype/typebox.
// The extension uses Type.Number/String (typebox-style builders); the fork's omptype
// exports those from its typebox module. The ai package's own re-export is type-only,
// so the value comes from typebox here.
export * from "../../../../.oh-my-pi/packages/ai/src/index.ts";
export { Type } from "../../../../.oh-my-pi/packages/omptype/src/typebox.ts";
export { type } from "../../../../.oh-my-pi/packages/omptype/src/typebox.ts";