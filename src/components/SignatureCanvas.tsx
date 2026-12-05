import React, { useEffect, useRef, useState } from "react";
import { Check, Eraser, PenTool } from "lucide-react";

interface SignatureCanvasProps {
  defaultSignerName?: string;
  existingSignature?: {
    signerName: string;
    signedAt?: string;
    downloadUrl?: string;
    dataUrl?: string;
  } | null;
  disabled?: boolean;
  saving?: boolean;
  onSaveSignature: (payload: {
    signerName: string;
    pngBlob: Blob;
    dataUrl: string;
  }) => Promise<void> | void;
}

export const SignatureCanvas: React.FC<SignatureCanvasProps> = ({
  defaultSignerName = "",
  existingSignature,
  disabled = false,
  saving = false,
  onSaveSignature,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [signerName, setSignerName] = useState(
    existingSignature?.signerName || defaultSignerName
  );
  const [isDrawing, setIsDrawing] = useState(false);
  const [hasStroke, setHasStroke] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!signerName && defaultSignerName) {
      setSignerName(defaultSignerName);
    }
  }, [defaultSignerName, signerName]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(280, Math.floor(rect.width || 480));
    const height = 160;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = "#000000";
    ctx.lineWidth = 2.5;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
  }, []);

  const getPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled || saving) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    canvas.setPointerCapture(e.pointerId);
    const pt = getPoint(e);
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y);
    setIsDrawing(true);
    setHasStroke(true);
    setError(null);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawing || disabled || saving) return;
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    const pt = getPoint(e);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawing) return;
    try {
      canvasRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer already released
    }
    setIsDrawing(false);
  };

  const handleClear = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const rect = canvas.getBoundingClientRect();
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, rect.width || 480, 160);
    setHasStroke(false);
    setError(null);
  };

  const handleConfirm = async () => {
    setError(null);
    if (!signerName.trim()) {
      setError("Enter the customer's full name before saving sign-off.");
      return;
    }
    if (!hasStroke) {
      setError("Ask the customer to sign inside the box first.");
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dataUrl = canvas.toDataURL("image/png");
    const pngBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), "image/png")
    );
    if (!pngBlob) {
      setError("Could not capture signature image. Please try again.");
      return;
    }
    await onSaveSignature({
      signerName: signerName.trim(),
      pngBlob,
      dataUrl,
    });
  };

  return (
    <div className="bg-slate-50 rounded-xl border border-black p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <PenTool className="w-4 h-4 text-black shrink-0" />
          <h4 className="text-sm font-black text-black">
            Customer On-Glass Sign-Off
          </h4>
        </div>
        {existingSignature?.signerName && (
          <span className="text-xs font-bold px-2.5 py-1 rounded-lg bg-emerald-50 text-black border border-black">
            Signed by {existingSignature.signerName}
          </span>
        )}
      </div>

      {existingSignature?.downloadUrl || existingSignature?.dataUrl ? (
        <div className="bg-white rounded-lg border border-black p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <p className="text-xs font-bold text-black">
              Recorded Signer: {existingSignature.signerName}
            </p>
            {existingSignature.signedAt && (
              <p className="text-[11px] font-medium text-black/70 tabular-nums">
                Signed at {new Date(existingSignature.signedAt).toLocaleString("en-GB")}
              </p>
            )}
          </div>
          <img
            src={existingSignature.downloadUrl || existingSignature.dataUrl}
            alt={`Signature of ${existingSignature.signerName}`}
            className="h-16 max-w-[220px] object-contain bg-white border border-black rounded-lg p-1"
          />
        </div>
      ) : null}

      <div className="space-y-1.5">
        <label className="block text-xs font-bold text-black">
          Customer Full Name
        </label>
        <input
          type="text"
          value={signerName}
          onChange={(e) => setSignerName(e.target.value)}
          disabled={disabled || saving}
          placeholder="e.g. Sarah Jenkins"
          className="w-full min-h-[44px] px-3 py-2 bg-white text-black text-sm font-medium rounded-lg border border-black focus:outline-none focus:ring-2 focus:ring-black"
        />
      </div>

      <div className="space-y-1.5">
        <label className="block text-xs font-bold text-black">
          Sign Below (Finger, Stylus, or Mouse)
        </label>
        <canvas
          ref={canvasRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className="w-full h-[160px] bg-white rounded-lg border border-black touch-none cursor-crosshair block"
        />
      </div>

      {error && (
        <p className="text-xs font-bold text-red-700 bg-red-50 border border-black rounded-lg px-3 py-2">
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handleClear}
          disabled={disabled || saving}
          className="min-h-[44px] px-4 py-2 rounded-lg border border-black bg-white hover:bg-slate-100 text-black text-xs font-black flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
        >
          <Eraser className="w-4 h-4" />
          Clear Pad
        </button>
        <button
          type="button"
          onClick={handleConfirm}
          disabled={disabled || saving}
          className="min-h-[44px] px-4 py-2 rounded-lg border border-black bg-slate-900 hover:bg-slate-800 text-white text-xs font-black flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
        >
          <Check className="w-4 h-4" />
          {saving ? "Saving Signature..." : "Save Customer Signature"}
        </button>
      </div>
    </div>
  );
};

export default SignatureCanvas;
