"use client";

import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { Eraser } from "lucide-react";
import { fitStrokes, inkLength, isSignature, type Point, type Stroke } from "../signature-geometry";

/**
 * Prancheta de assinatura desenhada com o dedo (ou mouse).
 *
 * Detalhes que fazem funcionar de verdade no celular:
 *  · Pointer Events unificam toque e mouse num só caminho.
 *  · `touch-action: none` impede a página de rolar enquanto a pessoa assina.
 *  · O canvas é escalado pelo devicePixelRatio, senão o traço sai borrado em
 *    tela retina.
 *  · O traço é guardado como caminho e redesenhado ao redimensionar. Se a área
 *    encolher (celular girado), a assinatura encolhe junto em vez de ser cortada.
 *  · Um toque sem querer não conta: só vale como assinatura a partir de um
 *    comprimento mínimo de traço.
 */

export interface SignaturePadHandle {
  /** PNG em data URI, ou null se ainda não há uma assinatura de verdade. */
  toDataURL: () => string | null;
  clear: () => void;
  /** Rola a página até a área de assinatura. */
  scrollIntoView: () => void;
}

export function SignaturePad({
  ref,
  label,
  onChangeEmpty,
}: {
  ref?: Ref<SignaturePadHandle>;
  label: string;
  /** Avisa a tela quando passa a valer como assinatura (e vice-versa). */
  onChangeEmpty?: (empty: boolean) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const strokesRef = useRef<Stroke[]>([]);
  const drawingRef = useRef(false);
  /** Limpa, com um traço curto demais, ou assinada. */
  const [state, setState] = useState<"blank" | "short" | "signed">("blank");

  const syncState = useCallback(() => {
    const strokes = strokesRef.current;
    // Quem já assinou só volta atrás pelo "Limpar": depois de encolher ao girar o
    // celular, medir de novo poderia recusar a mesma assinatura.
    const signed = strokes.length > 0 && (state === "signed" || isSignature(strokes));
    const next = signed ? "signed" : strokes.length > 0 ? "short" : "blank";
    setState(next);
    onChangeEmpty?.(next !== "signed");
  }, [onChangeEmpty, state]);

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const ratio = window.devicePixelRatio || 1;
    const { width, height } = canvas.getBoundingClientRect();
    const [pixelWidth, pixelHeight] = [Math.round(width * ratio), Math.round(height * ratio)];
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }

    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#241C1A";

    for (const stroke of strokesRef.current) {
      if (stroke.length === 0) continue;
      ctx.beginPath();
      const first = stroke[0]!;
      ctx.moveTo(first.x, first.y);
      if (stroke.length === 1) {
        // Um toque só: um ponto visível.
        ctx.lineTo(first.x + 0.1, first.y + 0.1);
      } else {
        for (let i = 1; i < stroke.length; i++) ctx.lineTo(stroke[i]!.x, stroke[i]!.y);
      }
      ctx.stroke();
    }
  }, []);

  // Observa a área em si, não a janela: ela também muda quando o layout muda.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver(() => {
      const { width, height } = canvas.getBoundingClientRect();
      strokesRef.current = fitStrokes(strokesRef.current, width, height);
      redraw();
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [redraw]);

  const clear = useCallback(() => {
    strokesRef.current = [];
    redraw();
    syncState();
  }, [redraw, syncState]);

  useImperativeHandle(
    ref,
    () => ({
      toDataURL: () => {
        const canvas = canvasRef.current;
        // O estado, e não o traço: depois de girar, a assinatura encolhida ainda vale.
        if (!canvas || state !== "signed") return null;
        return canvas.toDataURL("image/png");
      },
      clear,
      scrollIntoView: () =>
        canvasRef.current?.scrollIntoView({ block: "center", behavior: "smooth" }),
    }),
    [clear, state],
  );

  function pointFrom(event: React.PointerEvent<HTMLCanvasElement>): Point {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function handleDown(event: React.PointerEvent<HTMLCanvasElement>) {
    event.currentTarget.setPointerCapture(event.pointerId);
    drawingRef.current = true;
    strokesRef.current.push([pointFrom(event)]);
    redraw();
  }

  function handleMove(event: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawingRef.current) return;
    event.preventDefault();
    strokesRef.current.at(-1)?.push(pointFrom(event));
    redraw();
  }

  function handleUp() {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    // Um toque sem querer some sozinho; um traço curto fica, com o aviso.
    if (state !== "signed" && inkLength(strokesRef.current) === 0) strokesRef.current = [];
    redraw();
    syncState();
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium text-ink-700">{label}</span>
        <button
          type="button"
          onClick={clear}
          className="inline-flex min-h-11 items-center gap-1 px-2 text-xs text-ink-600 transition-colors hover:text-danger"
        >
          <Eraser className="size-3.5" aria-hidden />
          Limpar
        </button>
      </div>

      <div className="relative overflow-hidden rounded-(--radius-field) border border-line-strong bg-surface">
        <canvas
          ref={canvasRef}
          onPointerDown={handleDown}
          onPointerMove={handleMove}
          onPointerUp={handleUp}
          onPointerLeave={handleUp}
          onPointerCancel={handleUp}
          className="h-40 w-full cursor-crosshair touch-none"
          aria-label={label}
        />
        {state === "blank" && (
          <span className="pointer-events-none absolute inset-x-0 bottom-6 text-center text-xs text-ink-400">
            assine no espaço acima
          </span>
        )}
        {/* Linha de base, como numa ficha de papel. */}
        <span
          aria-hidden
          className="pointer-events-none absolute inset-x-6 bottom-5 border-b border-dashed border-line-strong"
        />
      </div>

      {state === "short" && (
        <p role="status" className="text-xs font-medium text-danger">
          O traço ficou curto demais. Assine com seu nome ou rubrica.
        </p>
      )}
    </div>
  );
}
