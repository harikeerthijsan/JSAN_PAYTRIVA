"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import { Expand, Minimize2, Minus, Plus } from "lucide-react";

type Document = { id: string; filename: string; mimeType: string };

export function PaymentDocumentViewer({ document }: { document: Document }) {
  const [zoom, setZoom] = useState(100);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (!expanded) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setExpanded(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded]);
  const pdf = document.mimeType === "application/pdf";
  const image = ["image/jpeg", "image/png"].includes(document.mimeType);
  const url = `/api/payment-documents/${document.id}?preview=1`;
  if (!pdf && !image) return <p className="payment-muted">Preview is not available for this file type. Use Download to open it in a compatible application.</p>;
  return <div className={`document-viewer${expanded ? " document-viewer-expanded" : ""}`}>
    <div className="document-viewer-toolbar" aria-label={`Preview controls for ${document.filename}`}>
      <strong>{document.filename}</strong>
      <button className="button button-secondary" type="button" aria-label="Zoom out" disabled={zoom <= 50} onClick={() => setZoom((value) => Math.max(50, value - 25))}><Minus size={15} /></button>
      <span aria-live="polite">{zoom}%</span>
      <button className="button button-secondary" type="button" aria-label="Zoom in" disabled={zoom >= 200} onClick={() => setZoom((value) => Math.min(200, value + 25))}><Plus size={15} /></button>
      <button className="button button-secondary" type="button" onClick={() => setExpanded((value) => !value)}>{expanded ? <><Minimize2 size={15} /> Minimize</> : <><Expand size={15} /> Maximize</>}</button>
      <a className="button button-secondary" target="_blank" rel="noopener noreferrer" href={url}>Open in new tab</a>
    </div>
    <div className="payment-preview document-preview-scroll">
      {pdf ? <iframe title={`Preview of ${document.filename}`} src={`${url}#zoom=${zoom}`} /> : <Image alt={`Preview of ${document.filename}`} src={url} width={900} height={700} unoptimized style={{ width: `${zoom}%`, maxWidth: "none", maxHeight: "none", height: "auto" }} />}
    </div>
  </div>;
}
