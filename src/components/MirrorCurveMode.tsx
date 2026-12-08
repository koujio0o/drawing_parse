import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import useUndoStack from '../hooks/useUndoStack';
import useDrawingCanvas from '../hooks/useDrawingCanvas';
import useZoomControls from '../hooks/useZoomControls';
import useGifExport from '../hooks/useGifExport';
import useCanvasResize from '../hooks/useCanvasResize';
import DrawingToolbar from './DrawingToolbar';
import {
  evaluateSymmetry,
  extractActivePenPolylines,
  generateMirrorQuestion,
  localToScreen,
  mirrorLocalPoint,
  mirrorScreenPoint,
  type CubicBezierSegment,
  type CurveCategory,
  type MirrorQuestion,
  type SymmetryFeedback,
} from '../utils/mirrorCurveGenerator';

const COLORS: string[] = ['#607d8b', '#ab47bc', '#81c784', '#64b5f6', '#111111'];

const CATEGORY_OPTIONS: { id: CurveCategory; label: string }[] = [
  { id: 'cheek_full', label: 'ほお・輪郭' },
  { id: 'cheek_focus', label: 'ほお集中' },
  { id: 'face_parts', label: '顔＋目眉' },
  { id: 'free_curve', label: '任意曲線' },
  { id: 'mix', label: 'ミックス' },
];

const readStoredCategory = (): CurveCategory => {
  const saved = localStorage.getItem('mirrorCurveCategory');
  if (
    saved === 'cheek_full' ||
    saved === 'cheek_focus' ||
    saved === 'face_parts' ||
    saved === 'free_curve' ||
    saved === 'mix'
  ) {
    return saved;
  }
  return 'cheek_full';
};

const readStoredBool = (key: string, fallback: boolean): boolean => {
  const saved = localStorage.getItem(key);
  return saved !== null ? saved === 'true' : fallback;
};

interface GeometryMetrics {
  cx: number;
  cy: number;
  scale: number;
}

const getGeometryMetrics = (width: number, height: number, zoom: number): GeometryMetrics => ({
  cx: width / 2,
  cy: height * 0.53,
  scale: Math.min(width, height) * 0.36 * zoom,
});

const drawBezierSegments = (
  ctx: CanvasRenderingContext2D,
  segments: CubicBezierSegment[],
  cx: number,
  cy: number,
  scale: number,
  axisAngleRad: number,
  mirrored: boolean,
) => {
  if (segments.length === 0) return;

  const mapPt = (pt: { u: number; v: number }) =>
    localToScreen(mirrored ? mirrorLocalPoint(pt) : pt, cx, cy, scale, axisAngleRad);

  ctx.beginPath();
  const first = mapPt(segments[0].p0);
  ctx.moveTo(first.x, first.y);

  for (const seg of segments) {
    const c1 = mapPt(seg.c1);
    const c2 = mapPt(seg.c2);
    const p3 = mapPt(seg.p3);
    ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, p3.x, p3.y);
  }
  ctx.stroke();
};

export default function MirrorCurveMode() {
  const guideCanvasRef = useRef<HTMLCanvasElement>(null);
  const drawCanvasRef = useRef<HTMLCanvasElement>(null);

  const [category, setCategory] = useState<CurveCategory>(readStoredCategory);
  const [showAxis, setShowAxis] = useState<boolean>(() =>
    readStoredBool('mirrorCurveShowAxis', true),
  );
  const [tiltAxis, setTiltAxis] = useState<boolean>(() =>
    readStoredBool('mirrorCurveTiltAxis', false),
  );
  const [showEndpointHints, setShowEndpointHints] = useState<boolean>(() =>
    readStoredBool('mirrorCurveEndpointHints', true),
  );
  const [showMirroredUser, setShowMirroredUser] = useState<boolean>(() =>
    readStoredBool('mirrorCurveShowMirroredUser', true),
  );
  const [isGridVisible, setIsGridVisible] = useState<boolean>(false);
  const [isAnswerVisible, setIsAnswerVisible] = useState<boolean>(false);
  const [question, setQuestion] = useState<MirrorQuestion>(() =>
    generateMirrorQuestion(readStoredCategory(), readStoredBool('mirrorCurveTiltAxis', false)),
  );
  const [feedback, setFeedback] = useState<SymmetryFeedback | null>(null);

  const stateRef = useRef({
    category,
    showAxis,
    tiltAxis,
    showEndpointHints,
    showMirroredUser,
    isGridVisible,
    isAnswerVisible,
    question,
    zoom: 1.0,
    width: typeof window !== 'undefined' ? window.innerWidth : 1024,
    height: typeof window !== 'undefined' ? window.innerHeight : 768,
  });

  stateRef.current.category = category;
  stateRef.current.showAxis = showAxis;
  stateRef.current.tiltAxis = tiltAxis;
  stateRef.current.showEndpointHints = showEndpointHints;
  stateRef.current.showMirroredUser = showMirroredUser;
  stateRef.current.isGridVisible = isGridVisible;
  stateRef.current.isAnswerVisible = isAnswerVisible;
  stateRef.current.question = question;

  const rawUndoStack = useUndoStack({ canvasRef: drawCanvasRef });

  const renderGuide = useCallback((forceAnswer?: boolean): SymmetryFeedback | null => {
    const canvas = guideCanvasRef.current;
    if (!canvas) return null;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const s = stateRef.current;
    const { width, height, zoom, question: q } = s;
    const showAnswer = forceAnswer !== undefined ? forceAnswer : s.isAnswerVisible;
    const { cx, cy, scale } = getGeometryMetrics(width, height, zoom);

    ctx.save();
    // Fill solid background
    ctx.fillStyle = '#f5f5f7';
    ctx.fillRect(0, 0, width, height);

    // 1. Optional grid + horizontal symmetry guides
    if (s.isGridVisible) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(q.axisAngleRad);

      const maxSpan = Math.max(width, height);
      const step = 0.2 * scale;
      const count = Math.ceil(maxSpan / step) + 2;

      ctx.strokeStyle = 'rgba(0, 122, 255, 0.14)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = -count; i <= count; i++) {
        if (i === 0) continue;
        const pos = i * step;
        ctx.moveTo(pos, -maxSpan);
        ctx.lineTo(pos, maxSpan);
        ctx.moveTo(-maxSpan, pos);
        ctx.lineTo(maxSpan, pos);
      }
      ctx.stroke();

      // Horizontal landmark guides (cheek peak, eye dip, chin, etc.)
      ctx.strokeStyle = 'rgba(0, 122, 255, 0.28)';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([5, 5]);
      ctx.beginPath();
      for (const v of q.horizontalGuides) {
        const y = v * scale;
        ctx.moveTo(-scale * 1.15, y);
        ctx.lineTo(scale * 1.15, y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    // 2. Symmetry axis line
    if (s.showAxis) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(q.axisAngleRad);
      const axisHalfLen = Math.max(width, height);
      ctx.strokeStyle = 'rgba(0, 122, 255, 0.5)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([7, 6]);
      ctx.beginPath();
      ctx.moveTo(0, -axisHalfLen);
      ctx.lineTo(0, axisHalfLen);
      ctx.stroke();
      ctx.setLineDash([]);

      // Small center cross mark
      ctx.strokeStyle = 'rgba(0, 122, 255, 0.65)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(-6, 0);
      ctx.lineTo(6, 0);
      ctx.stroke();
      ctx.restore();
    }

    // 3. Prompt curves (left half)
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const path of q.paths) {
      ctx.strokeStyle = '#1e293b';
      ctx.lineWidth = path.lineWidth;
      drawBezierSegments(ctx, path.segments, cx, cy, scale, q.axisAngleRad, false);

      if (path.segments.length > 0) {
        const startLocal = path.segments[0].p0;
        const endLocal = path.segments[path.segments.length - 1].p3;
        const endpoints = [startLocal, endLocal];

        for (const ep of endpoints) {
          const sp = localToScreen(ep, cx, cy, scale, q.axisAngleRad);
          ctx.fillStyle = '#007aff';
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, 3.5, 0, Math.PI * 2);
          ctx.fill();

          if (s.showEndpointHints && Math.abs(ep.u) > 0.03) {
            const mp = localToScreen(mirrorLocalPoint(ep), cx, cy, scale, q.axisAngleRad);
            ctx.strokeStyle = 'rgba(0, 122, 255, 0.55)';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(mp.x, mp.y, 5, 0, Math.PI * 2);
            ctx.stroke();
          }
        }
      }
    }

    // 4. Answer overlay & symmetry evaluation
    let computedFeedback: SymmetryFeedback | null = null;
    if (showAnswer) {
      // Mirrored target answer on right half
      ctx.save();
      ctx.globalAlpha = 0.88;
      ctx.strokeStyle = '#ff6d00';
      for (const path of q.paths) {
        ctx.lineWidth = path.lineWidth;
        drawBezierSegments(ctx, path.segments, cx, cy, scale, q.axisAngleRad, true);
      }
      ctx.restore();

      const strokes = rawUndoStack.getCurrentStrokes();

      // Mirrored user strokes overlaid onto the left prompt side
      if (s.showMirroredUser) {
        const activePolylines = extractActivePenPolylines(strokes);
        ctx.save();
        ctx.strokeStyle = 'rgba(171, 71, 188, 0.45)';
        ctx.lineWidth = 2.5;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (const poly of activePolylines) {
          if (poly.length === 0) continue;
          if (poly.length === 1) {
            const mp = mirrorScreenPoint(poly[0], cx, cy, q.axisAngleRad);
            ctx.fillStyle = 'rgba(171, 71, 188, 0.45)';
            ctx.beginPath();
            ctx.arc(mp.x, mp.y, 1.5, 0, Math.PI * 2);
            ctx.fill();
            continue;
          }
          ctx.beginPath();
          const firstM = mirrorScreenPoint(poly[0], cx, cy, q.axisAngleRad);
          ctx.moveTo(firstM.x, firstM.y);
          for (let i = 1; i < poly.length; i++) {
            const mp = mirrorScreenPoint(poly[i], cx, cy, q.axisAngleRad);
            ctx.lineTo(mp.x, mp.y);
          }
          ctx.stroke();
        }
        ctx.restore();
      }

      computedFeedback = evaluateSymmetry(strokes, q, cx, cy, scale);

      // Highlight up to 3 largest deviations
      if (computedFeedback.hasEnoughInput && computedFeedback.worstPoints.length > 0) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255, 59, 48, 0.55)';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 4]);
        for (const wp of computedFeedback.worstPoints) {
          ctx.beginPath();
          ctx.moveTo(wp.answer.x, wp.answer.y);
          ctx.lineTo(wp.user.x, wp.user.y);
          ctx.stroke();

          ctx.fillStyle = 'rgba(255, 59, 48, 0.75)';
          ctx.beginPath();
          ctx.arc(wp.answer.x, wp.answer.y, 3.5, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.setLineDash([]);
        ctx.restore();
      }
    }

    ctx.restore();
    return computedFeedback;
  }, [rawUndoStack]);

  const syncAfterStrokeChange = useCallback(() => {
    if (stateRef.current.isAnswerVisible) {
      const fb = renderGuide(true);
      setFeedback(fb);
    }
  }, [renderGuide]);

  // Wrap undoStack actions so every committed stroke or 3-finger undo refreshes the answer overlay
  const undoStack = useMemo(
    () => ({
      canvasRef: rawUndoStack.canvasRef,
      ctxRef: rawUndoStack.ctxRef,
      getCurrentStrokes: rawUndoStack.getCurrentStrokes,
      reset: rawUndoStack.reset,
      pushStroke: (stroke: Parameters<typeof rawUndoStack.pushStroke>[0]) => {
        rawUndoStack.pushStroke(stroke);
        syncAfterStrokeChange();
      },
      performUndo: (redrawAll?: Parameters<typeof rawUndoStack.performUndo>[0]) => {
        rawUndoStack.performUndo(redrawAll);
        syncAfterStrokeChange();
      },
      clearAll: (redrawAll?: Parameters<typeof rawUndoStack.clearAll>[0]) => {
        rawUndoStack.clearAll(redrawAll);
        syncAfterStrokeChange();
      },
    }),
    [rawUndoStack, syncAfterStrokeChange],
  );

  const drawing = useDrawingCanvas({
    undoStack,
    palette: COLORS,
  });

  const doRedraw = useCallback(() => {
    const ctx = rawUndoStack.ctxRef.current;
    if (ctx) drawing.redrawAll(ctx, rawUndoStack.getCurrentStrokes());
  }, [rawUndoStack, drawing]);

  useZoomControls({
    canvasRef: drawCanvasRef,
    minZoom: 0.6,
    maxZoom: 1.8,
    onZoomChange: (z) => {
      stateRef.current.zoom = z;
      const fb = renderGuide();
      if (stateRef.current.isAnswerVisible) setFeedback(fb);
    },
    getZoom: () => stateRef.current.zoom,
  });

  const gif = useGifExport({ filename: 'mirror_curve' });

  useCanvasResize({
    drawCanvasRef,
    extraCanvasRefs: [guideCanvasRef],
    redrawAll: doRedraw,
    onResize: (w, h) => {
      stateRef.current.width = w;
      stateRef.current.height = h;
      const fb = renderGuide();
      if (stateRef.current.isAnswerVisible) setFeedback(fb);
    },
  });

  useEffect(() => {
    const onContextMenu = (e: Event) => e.preventDefault();
    window.addEventListener('contextmenu', onContextMenu, { passive: false });
    const fb = renderGuide();
    if (stateRef.current.isAnswerVisible) setFeedback(fb);
    return () => {
      window.removeEventListener('contextmenu', onContextMenu);
    };
  }, [renderGuide]);

  const startNewQuestion = (nextCategory: CurveCategory, nextTilt: boolean) => {
    const nextQ = generateMirrorQuestion(nextCategory, nextTilt);
    stateRef.current.question = nextQ;
    stateRef.current.isAnswerVisible = false;
    stateRef.current.zoom = 1.0;

    setQuestion(nextQ);
    setIsAnswerVisible(false);
    setFeedback(null);

    rawUndoStack.reset();
    const ctx = rawUndoStack.ctxRef.current;
    if (ctx && drawCanvasRef.current) {
      ctx.clearRect(0, 0, drawCanvasRef.current.clientWidth, drawCanvasRef.current.clientHeight);
    }

    renderGuide(false);
  };

  const handleCategoryChange = (nextCat: CurveCategory) => {
    setCategory(nextCat);
    stateRef.current.category = nextCat;
    localStorage.setItem('mirrorCurveCategory', nextCat);
    startNewQuestion(nextCat, stateRef.current.tiltAxis);
  };

  const handleAxisToggle = (checked: boolean) => {
    setShowAxis(checked);
    stateRef.current.showAxis = checked;
    localStorage.setItem('mirrorCurveShowAxis', checked.toString());
    renderGuide();
  };

  const handleTiltToggle = (checked: boolean) => {
    setTiltAxis(checked);
    stateRef.current.tiltAxis = checked;
    localStorage.setItem('mirrorCurveTiltAxis', checked.toString());
    startNewQuestion(stateRef.current.category, checked);
  };

  const handleEndpointHintsToggle = (checked: boolean) => {
    setShowEndpointHints(checked);
    stateRef.current.showEndpointHints = checked;
    localStorage.setItem('mirrorCurveEndpointHints', checked.toString());
    renderGuide();
  };

  const handleShowMirroredUserToggle = (checked: boolean) => {
    setShowMirroredUser(checked);
    stateRef.current.showMirroredUser = checked;
    localStorage.setItem('mirrorCurveShowMirroredUser', checked.toString());
    const fb = renderGuide();
    if (stateRef.current.isAnswerVisible) setFeedback(fb);
  };

  const handleGridToggle = () => {
    const next = !stateRef.current.isGridVisible;
    stateRef.current.isGridVisible = next;
    setIsGridVisible(next);
    renderGuide();
  };

  const handleAnswerToggle = () => {
    const next = !stateRef.current.isAnswerVisible;
    stateRef.current.isAnswerVisible = next;
    setIsAnswerVisible(next);
    const fb = renderGuide(next);
    setFeedback(next ? fb : null);
  };

  const handleClearAll = () => {
    undoStack.clearAll(doRedraw);
  };

  const handleUndo = () => {
    undoStack.performUndo(doRedraw);
  };

  const handleExportGif = () => {
    gif.exportGif((withAnswer, exportWidth, exportHeight) => {
      const guideCanvas = guideCanvasRef.current;
      const drawCanvas = drawCanvasRef.current;
      if (!guideCanvas || !drawCanvas) return '';

      renderGuide(withAnswer);

      const tCanvas = document.createElement('canvas');
      tCanvas.width = exportWidth;
      tCanvas.height = exportHeight;
      const tCtx = tCanvas.getContext('2d');
      if (!tCtx) return '';

      tCtx.drawImage(guideCanvas, 0, 0, exportWidth, exportHeight);
      tCtx.drawImage(drawCanvas, 0, 0, exportWidth, exportHeight);

      if (withAnswer) {
        renderGuide(stateRef.current.isAnswerVisible);
      }

      return tCanvas.toDataURL('image/png');
    });
  };

  return (
    <>
      {/* Top-left settings & feedback panel */}
      <div
        className="glass-panel"
        style={{
          position: 'absolute',
          top: 20,
          left: 20,
          padding: 14,
          zIndex: 20,
          width: 240,
          maxHeight: 'calc(100dvh - 110px)',
          overflowY: 'auto',
        }}
      >
        <div
          style={{
            fontSize: 12,
            fontWeight: 700,
            color: '#475569',
            marginBottom: 8,
            padding: '4px 8px',
            background: 'rgba(0, 122, 255, 0.08)',
            borderRadius: 8,
          }}
        >
          {question.title}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
          {CATEGORY_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className={`btn-tool ${category === opt.id ? 'active' : ''}`}
              onClick={() => handleCategoryChange(opt.id)}
              style={{
                padding: '6px 10px',
                fontSize: 12,
                borderRadius: 14,
                background: category === opt.id ? 'var(--primary-color)' : '#e8eaed',
                color: category === opt.id ? '#fff' : '#333',
              }}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13, fontWeight: 600 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={showAxis}
              onChange={(e) => handleAxisToggle(e.target.checked)}
            />
            対称軸を表示
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={tiltAxis}
              onChange={(e) => handleTiltToggle(e.target.checked)}
            />
            対称軸を傾ける (±22°)
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={showEndpointHints}
              onChange={(e) => handleEndpointHintsToggle(e.target.checked)}
            />
            端点の目安を表示
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={showMirroredUser}
              onChange={(e) => handleShowMirroredUserToggle(e.target.checked)}
            />
            自分の線を左に反転比較
          </label>
        </div>

        {isAnswerVisible && feedback && (
          <div
            style={{
              marginTop: 12,
              padding: 10,
              borderRadius: 12,
              background: 'rgba(255, 255, 255, 0.78)',
              border: '1px solid rgba(0, 0, 0, 0.08)',
              fontSize: 12,
              lineHeight: 1.5,
            }}
          >
            {feedback.hasEnoughInput ? (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 4 }}>
                  <span style={{ fontWeight: 700, color: '#334155' }}>対称度</span>
                  <span style={{ fontSize: 18, fontWeight: 700, color: feedback.score >= 80 ? '#2da94f' : '#ff6d00' }}>
                    {feedback.score}%
                  </span>
                </div>
                <div style={{ color: '#475569', marginBottom: 4 }}>
                  平均ズレ: <strong>{feedback.avgErrorPx}px</strong>
                </div>
                <div style={{ color: '#1e293b', fontWeight: 600 }}>{feedback.biasHint}</div>
              </>
            ) : (
              <div style={{ color: '#64748b' }}>{feedback.biasHint}</div>
            )}
          </div>
        )}
      </div>

      {/* Prompt / Answer / Guide Canvas */}
      <canvas ref={guideCanvasRef} className="layer-canvas" style={{ zIndex: 5 }} />

      {/* User Drawing Canvas */}
      <canvas
        ref={drawCanvasRef}
        className="layer-canvas"
        style={{
          zIndex: 10,
          pointerEvents: 'auto',
          cursor: 'crosshair',
          touchAction: 'none',
        }}
        onPointerDown={drawing.handlers.onPointerDown}
        onPointerMove={drawing.handlers.onPointerMove}
        onPointerUp={drawing.handlers.onPointerUp}
        onPointerCancel={drawing.handlers.onPointerCancel}
        onLostPointerCapture={drawing.handlers.onLostPointerCapture}
        onTouchStart={drawing.handlers.onTouchStart}
        onTouchEnd={drawing.handlers.onTouchEnd}
        onTouchCancel={drawing.handlers.onTouchCancel}
      />

      {/* Bottom-center action buttons */}
      <div
        style={{
          position: 'absolute',
          bottom: 30,
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 20,
          display: 'flex',
          gap: 12,
        }}
      >
        <button type="button" className="glass-button btn-light" onClick={handleClearAll}>
          全消去
        </button>
        <button
          type="button"
          className="glass-button btn-success"
          onClick={() => startNewQuestion(category, tiltAxis)}
        >
          次のお題
        </button>
        <button
          type="button"
          className={`glass-button btn-primary outline ${isGridVisible ? 'active' : ''}`}
          onClick={handleGridToggle}
        >
          補助線
        </button>
        <button
          type="button"
          className={`glass-button ${isAnswerVisible ? 'btn-danger' : 'btn-primary'}`}
          style={{ width: 140 }}
          onClick={handleAnswerToggle}
        >
          {isAnswerVisible ? '答えを隠す' : '答え合わせ'}
        </button>
      </div>

      <DrawingToolbar
        drawing={drawing}
        onUndo={handleUndo}
        onExportGif={handleExportGif}
        isExporting={gif.isExporting}
      />
    </>
  );
}
