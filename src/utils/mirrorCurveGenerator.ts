import type { Point, Stroke } from '../types/drawing';

export type CurveCategory =
  | 'cheek_full'
  | 'cheek_focus'
  | 'face_parts'
  | 'free_curve'
  | 'mix';

export type ConcreteCurveCategory = Exclude<CurveCategory, 'mix'>;

/**
 * Local normalized coordinates relative to the symmetry center.
 * u <= 0 is the left (prompt) side, u >= 0 is the right (answer) side.
 * v increases downward (negative = top, positive = bottom).
 */
export interface LocalPoint {
  u: number;
  v: number;
}

export interface CubicBezierSegment {
  p0: LocalPoint;
  c1: LocalPoint;
  c2: LocalPoint;
  p3: LocalPoint;
}

export interface CurvePath {
  id: string;
  label: string;
  segments: CubicBezierSegment[];
  samples: LocalPoint[];
  lineWidth: number;
  isPrimary: boolean;
}

export interface MirrorQuestion {
  category: ConcreteCurveCategory;
  title: string;
  axisAngleRad: number;
  paths: CurvePath[];
  horizontalGuides: number[];
}

export interface WorstPoint {
  answer: Point;
  user: Point;
  dist: number;
}

export interface SymmetryFeedback {
  score: number;
  avgErrorPx: number;
  biasHint: string;
  hasEnoughInput: boolean;
  worstPoints: WorstPoint[];
}

const randRange = (min: number, max: number): number =>
  min + Math.random() * (max - min);

const clampLeft = (p: LocalPoint): LocalPoint => ({
  u: Math.min(0, p.u),
  v: p.v,
});

const clampSegmentLeft = (seg: CubicBezierSegment): CubicBezierSegment => ({
  p0: clampLeft(seg.p0),
  c1: clampLeft(seg.c1),
  c2: clampLeft(seg.c2),
  p3: clampLeft(seg.p3),
});

/**
 * Evaluates a cubic Bezier segment at parameter t in [0, 1].
 */
const evalCubic = (seg: CubicBezierSegment, t: number): LocalPoint => {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  const a = mt2 * mt;
  const b = 3 * mt2 * t;
  const c = 3 * mt * t2;
  const d = t2 * t;
  return {
    u: a * seg.p0.u + b * seg.c1.u + c * seg.c2.u + d * seg.p3.u,
    v: a * seg.p0.v + b * seg.c1.v + c * seg.c2.v + d * seg.p3.v,
  };
};

/**
 * High-density sampling of a chain of cubic Bezier segments.
 */
export const sampleBezierChain = (
  segments: CubicBezierSegment[],
  stepsPerSegment = 48,
): LocalPoint[] => {
  const out: LocalPoint[] = [];
  for (let s = 0; s < segments.length; s++) {
    const seg = segments[s];
    const startIdx = s === 0 ? 0 : 1;
    for (let i = startIdx; i <= stepsPerSegment; i++) {
      out.push(evalCubic(seg, i / stepsPerSegment));
    }
  }
  return out;
};

/**
 * Converts a local (u, v) coordinate to screen pixels.
 */
export const localToScreen = (
  p: LocalPoint,
  cx: number,
  cy: number,
  scale: number,
  axisAngleRad: number,
): Point => {
  const cos = Math.cos(axisAngleRad);
  const sin = Math.sin(axisAngleRad);
  return {
    x: cx + (p.u * cos - p.v * sin) * scale,
    y: cy + (p.u * sin + p.v * cos) * scale,
  };
};

/**
 * Converts a screen pixel coordinate back to local (u, v) space.
 */
export const screenToLocal = (
  p: Point,
  cx: number,
  cy: number,
  scale: number,
  axisAngleRad: number,
): LocalPoint => {
  const dx = (p.x - cx) / scale;
  const dy = (p.y - cy) / scale;
  const cos = Math.cos(axisAngleRad);
  const sin = Math.sin(axisAngleRad);
  return {
    u: dx * cos + dy * sin,
    v: -dx * sin + dy * cos,
  };
};

/**
 * Reflects a local point across the u = 0 symmetry axis.
 */
export const mirrorLocalPoint = (p: LocalPoint): LocalPoint => ({
  u: -p.u,
  v: p.v,
});

/**
 * Reflects a screen point across the tilted symmetry axis passing through (cx, cy).
 */
export const mirrorScreenPoint = (
  p: Point,
  cx: number,
  cy: number,
  axisAngleRad: number,
): Point => {
  const dx = p.x - cx;
  const dy = p.y - cy;
  const cos = Math.cos(axisAngleRad);
  const sin = Math.sin(axisAngleRad);
  const u = dx * cos + dy * sin;
  const v = -dx * sin + dy * cos;
  const mu = -u;
  return {
    x: cx + (mu * cos - v * sin),
    y: cy + (mu * sin + v * cos),
  };
};

/**
 * Builds a C1-smooth cubic Bezier chain from anchor points and per-anchor tangent slopes.
 * Each knot provides a point and an outgoing tangent vector (du, dv) whose scale controls handle length.
 */
interface SmoothKnot {
  pt: LocalPoint;
  inHandle?: LocalPoint;
  outHandle?: LocalPoint;
}

const buildSegmentsFromKnots = (knots: SmoothKnot[]): CubicBezierSegment[] => {
  const segments: CubicBezierSegment[] = [];
  for (let i = 0; i < knots.length - 1; i++) {
    const a = knots[i];
    const b = knots[i + 1];
    const c1 = a.outHandle
      ? { u: a.pt.u + a.outHandle.u, v: a.pt.v + a.outHandle.v }
      : { u: a.pt.u + (b.pt.u - a.pt.u) * 0.33, v: a.pt.v + (b.pt.v - a.pt.v) * 0.33 };
    const c2 = b.inHandle
      ? { u: b.pt.u + b.inHandle.u, v: b.pt.v + b.inHandle.v }
      : { u: b.pt.u - (b.pt.u - a.pt.u) * 0.33, v: b.pt.v - (b.pt.v - a.pt.v) * 0.33 };
    segments.push(clampSegmentLeft({ p0: a.pt, c1, c2, p3: b.pt }));
  }
  return segments;
};

const makePath = (
  id: string,
  label: string,
  segments: CubicBezierSegment[],
  lineWidth = 3.2,
  isPrimary = true,
): CurvePath => ({
  id,
  label,
  segments,
  samples: sampleBezierChain(segments),
  lineWidth,
  isPrimary,
});

interface FaceArchetype {
  name: string;
  templeU: number;
  templeV: number;
  eyeDipU: number;
  eyeDipV: number;
  cheekPeakU: number;
  cheekPeakV: number;
  jawCornerU: number;
  jawCornerV: number;
  chinV: number;
  chinRoundness: number;
  cheekRoundness: number;
}

const FACE_ARCHETYPES: FaceArchetype[] = [
  {
    name: 'ぷっくり頬（柔らかめ）',
    templeU: -0.60,
    templeV: -0.68,
    eyeDipU: -0.57,
    eyeDipV: -0.24,
    cheekPeakU: -0.68,
    cheekPeakV: 0.08,
    jawCornerU: -0.45,
    jawCornerV: 0.48,
    chinV: 0.78,
    chinRoundness: 0.17,
    cheekRoundness: 0.14,
  },
  {
    name: '標準バランス',
    templeU: -0.62,
    templeV: -0.70,
    eyeDipU: -0.59,
    eyeDipV: -0.22,
    cheekPeakU: -0.65,
    cheekPeakV: 0.06,
    jawCornerU: -0.46,
    jawCornerV: 0.46,
    chinV: 0.80,
    chinRoundness: 0.18,
    cheekRoundness: 0.12,
  },
  {
    name: 'シャープ・大人',
    templeU: -0.58,
    templeV: -0.72,
    eyeDipU: -0.56,
    eyeDipV: -0.25,
    cheekPeakU: -0.62,
    cheekPeakV: 0.00,
    jawCornerU: -0.39,
    jawCornerV: 0.44,
    chinV: 0.82,
    chinRoundness: 0.12,
    cheekRoundness: 0.10,
  },
  {
    name: '丸顔・童顔',
    templeU: -0.64,
    templeV: -0.64,
    eyeDipU: -0.63,
    eyeDipV: -0.22,
    cheekPeakU: -0.74,
    cheekPeakV: 0.12,
    jawCornerU: -0.52,
    jawCornerV: 0.50,
    chinV: 0.74,
    chinRoundness: 0.24,
    cheekRoundness: 0.15,
  },
  {
    name: '面長・クール',
    templeU: -0.54,
    templeV: -0.76,
    eyeDipU: -0.52,
    eyeDipV: -0.24,
    cheekPeakU: -0.57,
    cheekPeakV: 0.04,
    jawCornerU: -0.40,
    jawCornerV: 0.50,
    chinV: 0.85,
    chinRoundness: 0.15,
    cheekRoundness: 0.11,
  },
];

interface GeneratedFaceContour {
  title: string;
  contour: CurvePath;
  horizontalGuides: number[];
  params: {
    templeU: number;
    templeV: number;
    eyeDipU: number;
    eyeDipV: number;
    cheekPeakU: number;
    cheekPeakV: number;
    chinV: number;
  };
}

const generateFaceContour = (): GeneratedFaceContour => {
  const base = FACE_ARCHETYPES[Math.floor(Math.random() * FACE_ARCHETYPES.length)];
  const widthScale = randRange(0.95, 1.05);
  const heightShift = randRange(-0.02, 0.02);

  const templeU = base.templeU * widthScale + randRange(-0.02, 0.02);
  const templeV = base.templeV + heightShift + randRange(-0.02, 0.02);
  const eyeDipU = base.eyeDipU * widthScale + randRange(-0.015, 0.015);
  const eyeDipV = base.eyeDipV + heightShift + randRange(-0.02, 0.02);
  const cheekPeakU = Math.min(eyeDipU - 0.02, base.cheekPeakU * widthScale + randRange(-0.025, 0.02));
  const cheekPeakV = base.cheekPeakV + heightShift + randRange(-0.025, 0.025);
  const jawCornerU = base.jawCornerU * widthScale + randRange(-0.02, 0.02);
  const jawCornerV = base.jawCornerV + heightShift + randRange(-0.02, 0.02);
  const chinV = base.chinV + heightShift + randRange(-0.02, 0.02);

  // C1 smooth tangent vectors at interior knots
  const dipOutV = (cheekPeakV - templeV) * 0.16;
  const cheekTangV = (jawCornerV - eyeDipV) * 0.22;
  const jawTangU = (0 - cheekPeakU) * 0.18;
  const jawTangV = (chinV - cheekPeakV) * 0.22;

  const knots: SmoothKnot[] = [
    {
      pt: { u: templeU, v: templeV },
      outHandle: { u: (eyeDipU - templeU) * 0.3, v: (eyeDipV - templeV) * 0.35 },
    },
    {
      pt: { u: eyeDipU, v: eyeDipV },
      inHandle: { u: 0.008, v: -dipOutV },
      outHandle: { u: -0.01, v: dipOutV },
    },
    {
      pt: { u: cheekPeakU, v: cheekPeakV },
      inHandle: { u: -0.015, v: -base.cheekRoundness },
      outHandle: { u: 0.018, v: Math.max(base.cheekRoundness, cheekTangV) },
    },
    {
      pt: { u: jawCornerU, v: jawCornerV },
      inHandle: { u: -jawTangU * 0.85, v: -jawTangV * 0.78 },
      outHandle: { u: jawTangU * 0.85, v: jawTangV * 0.78 },
    },
    {
      pt: { u: 0, v: chinV },
      inHandle: { u: -base.chinRoundness, v: -0.008 },
    },
  ];

  const segments = buildSegmentsFromKnots(knots);
  return {
    title: `顔の輪郭：${base.name}`,
    contour: makePath('face_contour', '輪郭（こめかみ〜頬〜顎）', segments, 3.2, true),
    horizontalGuides: [templeV, eyeDipV, cheekPeakV, jawCornerV, chinV],
    params: { templeU, templeV, eyeDipU, eyeDipV, cheekPeakU, cheekPeakV, chinV },
  };
};

const generateCheekFocus = (): Omit<MirrorQuestion, 'axisAngleRad'> => {
  const variant = Math.floor(Math.random() * 3);

  if (variant === 0) {
    // Plump S-curve cheek (temple edge -> eye dip -> full cheek -> chin)
    const startU = randRange(-0.72, -0.62);
    const startV = randRange(-0.62, -0.52);
    const dipU = startU + randRange(0.03, 0.08);
    const dipV = randRange(-0.28, -0.18);
    const peakU = randRange(-0.84, -0.72);
    const peakV = randRange(0.08, 0.22);
    const chinV = randRange(0.66, 0.76);

    const knots: SmoothKnot[] = [
      {
        pt: { u: startU, v: startV },
        outHandle: { u: (dipU - startU) * 0.4, v: 0.14 },
      },
      {
        pt: { u: dipU, v: dipV },
        inHandle: { u: 0.01, v: -0.11 },
        outHandle: { u: -0.015, v: 0.14 },
      },
      {
        pt: { u: peakU, v: peakV },
        inHandle: { u: -0.01, v: -0.16 },
        outHandle: { u: 0.03, v: 0.24 },
      },
      {
        pt: { u: 0, v: chinV },
        inHandle: { u: randRange(-0.34, -0.22), v: -0.015 },
      },
    ];

    const segments = buildSegmentsFromKnots(knots);
    return {
      category: 'cheek_focus',
      title: 'ほお集中：ぷっくりS字ライン',
      paths: [makePath('cheek_focus', '頬〜顎ライン', segments, 3.6, true)],
      horizontalGuides: [startV, dipV, peakV, chinV],
    };
  }

  if (variant === 1) {
    // Soft rounded C-cheek (high cheek fullness -> gentle jaw -> chin)
    const startU = randRange(-0.78, -0.66);
    const startV = randRange(-0.56, -0.44);
    const peakU = Math.min(startU - 0.03, randRange(-0.84, -0.74));
    const peakV = randRange(0.02, 0.18);
    const chinV = randRange(0.64, 0.74);

    const knots: SmoothKnot[] = [
      {
        pt: { u: startU, v: startV },
        outHandle: { u: (peakU - startU) * 0.65, v: 0.2 },
      },
      {
        pt: { u: peakU, v: peakV },
        inHandle: { u: -0.005, v: -0.18 },
        outHandle: { u: 0.015, v: 0.25 },
      },
      {
        pt: { u: 0, v: chinV },
        inHandle: { u: randRange(-0.36, -0.24), v: -0.01 },
      },
    ];

    const segments = buildSegmentsFromKnots(knots);
    return {
      category: 'cheek_focus',
      title: 'ほお集中：ふっくら丸みライン',
      paths: [makePath('cheek_focus', '頬〜顎ライン', segments, 3.6, true)],
      horizontalGuides: [startV, peakV, chinV],
    };
  }

  // Sculpted cheekbone + slim jaw taper
  const startU = randRange(-0.68, -0.58);
  const startV = randRange(-0.62, -0.50);
  const zygomaU = startU - randRange(0.06, 0.12);
  const zygomaV = randRange(-0.14, -0.02);
  const jawU = randRange(-0.52, -0.42);
  const jawV = randRange(0.36, 0.46);
  const chinV = randRange(0.68, 0.78);

  const knots: SmoothKnot[] = [
    {
      pt: { u: startU, v: startV },
      outHandle: { u: (zygomaU - startU) * 0.4, v: 0.18 },
    },
    {
      pt: { u: zygomaU, v: zygomaV },
      inHandle: { u: -0.005, v: -0.14 },
      outHandle: { u: 0.01, v: 0.17 },
    },
    {
      pt: { u: jawU, v: jawV },
      inHandle: { u: -0.06, v: -0.14 },
      outHandle: { u: 0.07, v: 0.16 },
    },
    {
      pt: { u: 0, v: chinV },
      inHandle: { u: randRange(-0.22, -0.14), v: -0.02 },
    },
  ];

  const segments = buildSegmentsFromKnots(knots);
  return {
    category: 'cheek_focus',
    title: 'ほお集中：頬骨〜顎シャープ',
    paths: [makePath('cheek_focus', '頬骨〜顎ライン', segments, 3.6, true)],
    horizontalGuides: [startV, zygomaV, jawV, chinV],
  };
};

const generateFaceWithParts = (): Omit<MirrorQuestion, 'axisAngleRad'> => {
  const face = generateFaceContour();
  const { eyeDipU, eyeDipV } = face.params;

  // Left brow inside left face area (u < -0.10)
  const browInnerU = randRange(-0.18, -0.13);
  const browOuterU = Math.max(eyeDipU + 0.10, randRange(-0.48, -0.40));
  const browBaseV = eyeDipV - randRange(0.14, 0.20);
  const browStyle = Math.floor(Math.random() * 3); // 0: arch, 1: straight, 2: soft droop
  const browPeakOffsetV = browStyle === 0 ? -0.06 : browStyle === 1 ? -0.02 : 0.01;
  const browTailOffsetV = browStyle === 0 ? 0.015 : browStyle === 1 ? -0.015 : 0.055;

  const browSeg = clampSegmentLeft({
    p0: { u: browInnerU, v: browBaseV },
    c1: { u: browInnerU + (browOuterU - browInnerU) * 0.42, v: browBaseV + browPeakOffsetV },
    c2: { u: browInnerU + (browOuterU - browInnerU) * 0.78, v: browBaseV + browPeakOffsetV * 0.5 },
    p3: { u: browOuterU, v: browBaseV + browTailOffsetV },
  });

  // Left eye upper lid curve (inside left half)
  const eyeInnerU = browInnerU - randRange(0.00, 0.02);
  const eyeOuterU = browOuterU + randRange(0.02, 0.05);
  const eyeBaseV = eyeDipV - randRange(0.01, 0.04);
  const eyeArch = randRange(0.055, 0.085);
  const eyeTailShift = browStyle === 2 ? 0.025 : browStyle === 0 ? -0.02 : 0.0;

  const eyeSeg = clampSegmentLeft({
    p0: { u: eyeInnerU, v: eyeBaseV + 0.015 },
    c1: { u: eyeInnerU + (eyeOuterU - eyeInnerU) * 0.32, v: eyeBaseV - eyeArch },
    c2: { u: eyeInnerU + (eyeOuterU - eyeInnerU) * 0.72, v: eyeBaseV - eyeArch * 0.75 + eyeTailShift },
    p3: { u: eyeOuterU, v: eyeBaseV + eyeTailShift },
  });

  return {
    category: 'face_parts',
    title: `${face.title}＋目眉`,
    paths: [
      face.contour,
      makePath('left_brow', '眉', [browSeg], 2.8, false),
      makePath('left_eye', '上まぶた', [eyeSeg], 2.8, false),
    ],
    horizontalGuides: [...face.horizontalGuides, browBaseV, eyeBaseV],
  };
};

const generateFreeCurve = (): Omit<MirrorQuestion, 'axisAngleRad'> => {
  const pattern = Math.floor(Math.random() * 5);

  if (pattern === 0) {
    // C-curve
    const topU = randRange(-0.35, -0.05);
    const topV = randRange(-0.72, -0.52);
    const botU = randRange(-0.35, -0.05);
    const botV = randRange(0.52, 0.72);
    const bulgeU = randRange(-0.85, -0.55);
    const seg = clampSegmentLeft({
      p0: { u: topU, v: topV },
      c1: { u: bulgeU, v: topV + (botV - topV) * 0.25 },
      c2: { u: bulgeU, v: topV + (botV - topV) * 0.75 },
      p3: { u: botU, v: botV },
    });
    return {
      category: 'free_curve',
      title: '任意曲線：C字カーブ',
      paths: [makePath('free_c', 'C字カーブ', [seg], 3.4, true)],
      horizontalGuides: [topV, (topV + botV) / 2, botV],
    };
  }

  if (pattern === 1) {
    // S-curve with inflection point
    const p0 = { u: randRange(-0.45, -0.12), v: randRange(-0.74, -0.58) };
    const midU = randRange(-0.55, -0.35);
    const midV = randRange(-0.08, 0.08);
    const p2 = { u: randRange(-0.35, -0.05), v: randRange(0.58, 0.74) };
    const outBulge = randRange(-0.86, -0.68);
    const inBulge = randRange(-0.26, -0.10);

    const knots: SmoothKnot[] = [
      { pt: p0, outHandle: { u: (outBulge - p0.u) * 0.85, v: 0.24 } },
      {
        pt: { u: midU, v: midV },
        inHandle: { u: -0.18, v: -0.18 },
        outHandle: { u: 0.18, v: 0.18 },
      },
      { pt: p2, inHandle: { u: inBulge - p2.u, v: -0.22 } },
    ];
    const segments = buildSegmentsFromKnots(knots);
    return {
      category: 'free_curve',
      title: '任意曲線：S字カーブ',
      paths: [makePath('free_s', 'S字カーブ', segments, 3.4, true)],
      horizontalGuides: [p0.v, midV, p2.v],
    };
  }

  if (pattern === 2) {
    // Closed organic silhouette (both ends on u = 0: heart / petal)
    const topV = randRange(-0.52, -0.36);
    const botV = randRange(0.62, 0.76);
    const lobeU = randRange(-0.84, -0.62);
    const lobeV = randRange(-0.38, -0.14);

    const knots: SmoothKnot[] = [
      { pt: { u: 0, v: topV }, outHandle: { u: -0.28, v: -0.24 } },
      {
        pt: { u: lobeU, v: lobeV },
        inHandle: { u: 0.02, v: -0.22 },
        outHandle: { u: 0.02, v: 0.28 },
      },
      { pt: { u: 0, v: botV }, inHandle: { u: -0.26, v: -0.14 } },
    ];
    const segments = buildSegmentsFromKnots(knots);
    return {
      category: 'free_curve',
      title: '任意曲線：閉じシルエット',
      paths: [makePath('free_closed', '閉じシルエット', segments, 3.4, true)],
      horizontalGuides: [topV, lobeV, botV],
    };
  }

  if (pattern === 3) {
    // Multi-wave (3 segments)
    const v0 = -0.72;
    const v1 = -0.24;
    const v2 = 0.24;
    const v3 = 0.72;
    const u0 = randRange(-0.28, -0.12);
    const u1 = randRange(-0.82, -0.62);
    const u2 = randRange(-0.42, -0.22);
    const u3 = randRange(-0.76, -0.45);

    const knots: SmoothKnot[] = [
      { pt: { u: u0, v: v0 }, outHandle: { u: -0.26, v: 0.12 } },
      { pt: { u: u1, v: v1 }, inHandle: { u: -0.02, v: -0.16 }, outHandle: { u: 0.02, v: 0.16 } },
      { pt: { u: u2, v: v2 }, inHandle: { u: -0.02, v: -0.16 }, outHandle: { u: -0.02, v: 0.16 } },
      { pt: { u: u3, v: v3 }, inHandle: { u: 0.14, v: -0.14 } },
    ];
    const segments = buildSegmentsFromKnots(knots);
    return {
      category: 'free_curve',
      title: '任意曲線：複合ウェーブ',
      paths: [makePath('free_wave', '複合ウェーブ', segments, 3.4, true)],
      horizontalGuides: [v0, v1, v2, v3],
    };
  }

  // Vase / amphora silhouette (bottom anchored at u = 0)
  const rimU = randRange(-0.42, -0.26);
  const rimV = -0.74;
  const neckU = randRange(-0.26, -0.15);
  const neckV = -0.34;
  const bellyU = randRange(-0.84, -0.62);
  const bellyV = randRange(0.10, 0.26);
  const footU = randRange(-0.34, -0.20);
  const footV = 0.72;

  const knots: SmoothKnot[] = [
    { pt: { u: rimU, v: rimV }, outHandle: { u: (neckU - rimU) * 0.7, v: 0.15 } },
    {
      pt: { u: neckU, v: neckV },
      inHandle: { u: 0.01, v: -0.14 },
      outHandle: { u: -0.02, v: 0.16 },
    },
    {
      pt: { u: bellyU, v: bellyV },
      inHandle: { u: -0.01, v: -0.20 },
      outHandle: { u: 0.01, v: 0.24 },
    },
    {
      pt: { u: footU, v: footV },
      inHandle: { u: -0.14, v: -0.12 },
      outHandle: { u: 0.10, v: 0.03 },
    },
    { pt: { u: 0, v: footV + 0.02 }, inHandle: { u: -0.10, v: 0 } },
  ];
  const segments = buildSegmentsFromKnots(knots);
  return {
    category: 'free_curve',
    title: '任意曲線：壺シルエット',
    paths: [makePath('free_vase', '壺シルエット', segments, 3.4, true)],
    horizontalGuides: [rimV, neckV, bellyV, footV],
  };
};

/**
 * Generates a mirror-drawing prompt question for the selected category.
 */
export const generateMirrorQuestion = (
  category: CurveCategory,
  tiltAxis: boolean,
): MirrorQuestion => {
  let concrete: ConcreteCurveCategory;
  if (category === 'mix') {
    const r = Math.random();
    if (r < 0.34) concrete = 'cheek_full';
    else if (r < 0.64) concrete = 'cheek_focus';
    else if (r < 0.84) concrete = 'face_parts';
    else concrete = 'free_curve';
  } else {
    concrete = category;
  }

  const deg = tiltAxis
    ? (Math.random() < 0.5 ? -1 : 1) * randRange(5, 22)
    : 0;
  const axisAngleRad = (deg * Math.PI) / 180;

  if (concrete === 'cheek_full') {
    const face = generateFaceContour();
    return {
      category: 'cheek_full',
      title: face.title,
      axisAngleRad,
      paths: [face.contour],
      horizontalGuides: face.horizontalGuides,
    };
  }

  if (concrete === 'cheek_focus') {
    return { ...generateCheekFocus(), axisAngleRad };
  }

  if (concrete === 'face_parts') {
    return { ...generateFaceWithParts(), axisAngleRad };
  }

  return { ...generateFreeCurve(), axisAngleRad };
};

const interpolatePolyline = (pts: Point[], stepPx = 6): Point[] => {
  if (pts.length === 0) return [];
  const res: Point[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    if (dist > stepPx) {
      const steps = Math.ceil(dist / stepPx);
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        res.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      }
    } else {
      res.push(b);
    }
  }
  return res;
};

/**
 * Extracts active (non-erased) pen polylines from a stroke history,
 * accurately respecting chronological eraser strokes.
 */
export const extractActivePenPolylines = (strokes: Stroke[]): Point[][] => {
  interface TrackedStroke {
    pts: { x: number; y: number; alive: boolean }[];
  }
  const tracked: TrackedStroke[] = [];

  for (const stroke of strokes) {
    if (stroke.points.length === 0) continue;

    if (stroke.tool === 'pen') {
      const dense = interpolatePolyline(stroke.points, 6);
      tracked.push({
        pts: dense.map((p) => ({ x: p.x, y: p.y, alive: true })),
      });
    } else {
      const eraserPts = interpolatePolyline(stroke.points, 6);
      const radiusSq = (stroke.width * 0.55) ** 2;
      for (const tStroke of tracked) {
        for (const p of tStroke.pts) {
          if (!p.alive) continue;
          for (const ep of eraserPts) {
            const dx = p.x - ep.x;
            const dy = p.y - ep.y;
            if (dx * dx + dy * dy <= radiusSq) {
              p.alive = false;
              break;
            }
          }
        }
      }
    }
  }

  const polylines: Point[][] = [];
  for (const tStroke of tracked) {
    let current: Point[] = [];
    for (const p of tStroke.pts) {
      if (p.alive) {
        current.push({ x: p.x, y: p.y });
      } else if (current.length > 0) {
        polylines.push(current);
        current = [];
      }
    }
    if (current.length > 0) {
      polylines.push(current);
    }
  }
  return polylines;
};

/**
 * Evaluates how accurately the user's strokes on the right half mirror the prompt curves.
 */
export const evaluateSymmetry = (
  strokes: Stroke[],
  question: MirrorQuestion,
  cx: number,
  cy: number,
  scale: number,
): SymmetryFeedback => {
  const polylines = extractActivePenPolylines(strokes);
  const userPts: Point[] = [];
  for (const poly of polylines) {
    for (const p of poly) {
      const local = screenToLocal(p, cx, cy, scale, question.axisAngleRad);
      if (local.u >= -0.06) {
        userPts.push(p);
      }
    }
  }

  if (userPts.length < 8) {
    return {
      score: 0,
      avgErrorPx: 0,
      biasHint: '右半分に曲線を描いてから「答え合わせ」を押してください。',
      hasEnoughInput: false,
      worstPoints: [],
    };
  }

  const answerPts: Point[] = [];
  for (const path of question.paths) {
    for (const sample of path.samples) {
      const mirrored = mirrorLocalPoint(sample);
      answerPts.push(localToScreen(mirrored, cx, cy, scale, question.axisAngleRad));
    }
  }

  let sumAtoU = 0;
  let sumDu = 0;
  let sumDv = 0;
  const candidates: WorstPoint[] = [];

  for (const ap of answerPts) {
    let minDist = Infinity;
    let nearestUser = userPts[0];
    for (const up of userPts) {
      const d = Math.hypot(ap.x - up.x, ap.y - up.y);
      if (d < minDist) {
        minDist = d;
        nearestUser = up;
      }
    }
    sumAtoU += minDist;
    const apLocal = screenToLocal(ap, cx, cy, scale, question.axisAngleRad);
    const upLocal = screenToLocal(nearestUser, cx, cy, scale, question.axisAngleRad);
    sumDu += upLocal.u - apLocal.u;
    sumDv += upLocal.v - apLocal.v;
    candidates.push({ answer: ap, user: nearestUser, dist: minDist });
  }

  let sumUtoA = 0;
  for (const up of userPts) {
    let minDist = Infinity;
    for (const ap of answerPts) {
      const d = Math.hypot(up.x - ap.x, up.y - ap.y);
      if (d < minDist) {
        minDist = d;
      }
    }
    sumUtoA += minDist;
  }

  const dAtoU = sumAtoU / answerPts.length;
  const dUtoA = sumUtoA / userPts.length;
  const avgErrorPx = (dAtoU + dUtoA) / 2;

  const score = Math.max(
    0,
    Math.min(100, Math.round(100 * Math.exp(-avgErrorPx / (scale * 0.13)))),
  );

  const avgDu = sumDu / answerPts.length;
  const avgDv = sumDv / answerPts.length;
  const hints: string[] = [];

  if (avgDu > 0.03) hints.push('右が少し外側（広め）');
  else if (avgDu < -0.03) hints.push('右が少し内側（細め）');

  if (avgDv > 0.03) hints.push('やや下寄りにズレ');
  else if (avgDv < -0.03) hints.push('やや上寄りにズレ');

  let biasHint = 'とてもバランスが良いです！';
  if (hints.length > 0) {
    biasHint = `${hints.join('・')}の傾向があります`;
  } else if (avgErrorPx > scale * 0.08) {
    biasHint = '曲線の膨らみ位置や角度を少し見直してみましょう';
  }

  // Pick up to 3 spatially separated worst points (> 10px error)
  candidates.sort((a, b) => b.dist - a.dist);
  const worstPoints: WorstPoint[] = [];
  const minSeparation = Math.max(24, scale * 0.18);
  for (const c of candidates) {
    if (c.dist <= 10) break;
    const tooClose = worstPoints.some(
      (w) => Math.hypot(w.answer.x - c.answer.x, w.answer.y - c.answer.y) < minSeparation,
    );
    if (!tooClose) {
      worstPoints.push(c);
      if (worstPoints.length >= 3) break;
    }
  }

  return {
    score,
    avgErrorPx: Math.round(avgErrorPx),
    biasHint,
    hasEnoughInput: true,
    worstPoints,
  };
};
