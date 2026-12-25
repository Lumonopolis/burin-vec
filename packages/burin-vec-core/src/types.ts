export type StrokeLayer = "primary" | "crosshatch";
export type GcodeUnits = "mm" | "in";
export type CncController = "grbl" | "linuxcnc" | "mach3" | "shopbot";
export type TearoutRisk = "none" | "caution" | "high";

export interface FlowGuide {
  points: Array<[number, number]>;
  radiusPx?: number;
  strength?: number;
}

export interface DetailBrush {
  points: Array<[number, number]>;
  radiusPx?: number;
  strength?: number;
}

export interface CubicSegment {
  p0: [number, number];
  p1: [number, number];
  p2: [number, number];
  p3: [number, number];
  r0: number;
  r3: number;
}

export interface EngravingStroke {
  layer: StrokeLayer;
  /** Packed interleaved XY pairs: [x0, y0, x1, y1, ...] */
  points: Float64Array;
  /** Half-width in pixels at each point */
  radii: Float64Array;
  cubics: CubicSegment[];
}

export interface EtfFields {
  tx: Float32Array;
  ty: Float32Array;
  coh: Float32Array;
  tone: Float32Array;
}

export interface EngravingResult {
  width: number;
  height: number;
  pitchPx: number;
  strokes: EngravingStroke[];
  rawPointCount: number;
  unsortedTravelPx: number;
  sortedTravelPx: number;
  tx?: Float32Array;
  ty?: Float32Array;
  coh?: Float32Array;
  tone?: Float32Array;
  detail?: Float32Array;
}

export interface EngraveOptions {
  pitchPx?: number;
  flowStrength?: number;
  baseAngleDeg?: number;
  sigmaGrad?: number;
  sigmaTensor?: number;
  edgeBoost?: number;
  crossHatch?: boolean;
  crossThresh?: number;
  crossStrength?: number;
  crossPitchRatio?: number;
  crossAngleDeg?: number;
  autoDetail?: number;
  stippleStrength?: number;
  gamma?: number;
  invertTone?: boolean;
  flowGuides?: FlowGuide[];
  detailBrushes?: DetailBrush[];
  curveTol?: number;
  widthTol?: number;
  returnFields?: boolean;
  backend?: "auto" | "wasm" | "ts";
}

export interface RibbonSvgOptions {
  inkColor?: string;
  paperColor?: string;
  includePaperBg?: boolean;
  includeInkscapePowerstroke?: boolean;
  widthScale?: number;
  simplifyTolPx?: number;
}

export interface PlotterSvgOptions {
  primaryColor?: string;
  crossColor?: string;
  penWidthPx?: number;
}

export interface VcarveGcodeOptions {
  widthMm?: number;
  vbitAngleDeg?: number;
  maxDepthMm?: number;
  stepdownMm?: number;
  safeZMm?: number;
  feedMmMin?: number;
  plungeMmMin?: number;
  spindleRpm?: number;
  units?: GcodeUnits;
  controller?: CncController;
  widthScale?: number;
  simplifyTolMm?: number;
  mergeGapMm?: number;
  rapidMmMin?: number;
}

export interface VcarveStats {
  widthMm: number;
  heightMm: number;
  maxActualDepthMm: number;
  pitchMm: number;
  maxGrooveWidthMm: number;
  minRidgeMm: number;
  tearoutRisk: TearoutRisk;
  passCount: number;
  strokeCount: number;
  simplifiedPoints: number;
  cutDistMm: number;
  plungeDistMm: number;
  rapidDistMm: number;
  estMinutes: number;
}
