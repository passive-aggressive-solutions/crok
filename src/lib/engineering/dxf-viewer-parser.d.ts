declare module "dxf-viewer/src/parser/DxfParser.js" {
  export default class DxfParser {
    parseSync(source: string): { entities?: { type: string }[]; header?: unknown; blocks?: unknown };
  }
}

declare module "dxf-viewer/src/DxfScene.js" {
  export class DxfScene {
    constructor(options?: object);
    Build(dxf: unknown, fonts: unknown[]): Promise<void>;
    scene?: { batches?: unknown[]; vertices?: { byteLength: number } };
  }
}

declare module "dxf-viewer/src/ColorTransform.js" {
  export function TransformColor(color: number, clearColor: number, colorCorrection: boolean, blackWhiteInversion: boolean): number;
}

declare module "opentype.js" {
  const opentype: { parse(data: ArrayBuffer): unknown };
  export default opentype;
}

declare module "dxf-viewer/src/DxfWorker.js" {
  export class DxfWorker {
    constructor(worker: unknown, isWorker?: boolean);
  }
}
