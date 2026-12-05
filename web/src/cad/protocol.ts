import type { BodyDef, BooleanOp } from './types';

export type CadRequest =
  | { type: 'putAsset'; key: string; blob: Blob }
  | { type: 'build'; def: BodyDef }
  | { type: 'exportStep'; items: { def: BodyDef; matrix: number[] }[] }
  | { type: 'meshBoolean'; op: BooleanOp; a: Float32Array; b: Float32Array };
