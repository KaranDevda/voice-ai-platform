"use client";
import { Upload, X } from "lucide-react";
import { useRef, useState } from "react";
import { T } from "../t";

/** An upload box: click to browse or drag a file onto it. Shows the chosen file with a remove button. */
export function FileDrop({ accept, hint, label = "Click to upload or drag a file here", required, disabled, onFile, ariaLabel }: {
  accept: string; hint?: string; label?: string; required?: boolean; disabled?: boolean; ariaLabel?: string;
  onFile: (file: File | null) => void | Promise<void>;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [over, setOver] = useState(false);

  function choose(f: File | null) {
    setFile(f);
    if (!f && ref.current) ref.current.value = "";
    void onFile(f);
  }
  function drop(e: React.DragEvent) {
    e.preventDefault(); setOver(false);
    const f = e.dataTransfer.files?.[0];
    if (!f || disabled) return;
    if (ref.current) { const dt = new DataTransfer(); dt.items.add(f); ref.current.files = dt.files; }
    choose(f);
  }

  return (
    <div>
      <label
        onDragOver={(e) => { e.preventDefault(); if (!disabled) setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={drop}
        className={`flex cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed px-4 py-6 text-center text-sm transition-colors ${over ? "border-primary bg-primary/5" : "border-border hover:bg-muted/50"} ${disabled ? "pointer-events-none opacity-50" : ""}`}
      >
        <Upload className="h-5 w-5 text-muted-foreground" aria-hidden />
        <span className="font-medium"><T>{label}</T></span>
        {hint && <span className="text-xs text-muted-foreground"><T>{hint}</T></span>}
        <input ref={ref} type="file" accept={accept} required={required && !file} disabled={disabled} aria-label={ariaLabel ?? label} className="sr-only" onChange={(e) => choose(e.target.files?.[0] ?? null)} />
      </label>
      {file && (
        <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm" role="status">
          <span className="truncate">{file.name} <span className="text-xs text-muted-foreground">({Math.max(1, Math.round(file.size / 1024))} KB)</span></span>
          <button type="button" onClick={() => choose(null)} aria-label="Remove file" className="text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>
        </div>
      )}
    </div>
  );
}
