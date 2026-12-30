"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import { Expand, Minimize2, Minus, Plus } from "lucide-react";

type Document = { id: string; filename: string; mimeType: string };

export function PaymentDocumentViewer({ document }: { document: Document }) {
  return <Viewer filename={document.filename} mimeType={document.mimeType} url={`/api/payment-documents/${document.id}?preview=1`} />;
}

export function LocalPaymentDocumentViewer({ file }: { file: File }) {
  const mimeType = /\.pdf$/i.test(file.name) ? "application/pdf" : /\.jpe?g$/i.test(file.name) ? "image/jpeg" : "";
  return <LocalViewer file={file} mimeType={mimeType} />;
}

function LocalViewer({ file, mimeType }: { file: File; mimeType: string }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const objectUrl = URL.createObjectURL(new Blob([file], { type: mimeType || "application/octet-stream" }));
    // The URL is an external browser resource; it must be created and revoked after mount.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file, mimeType]);
  if (!url) return <p role="status">Preparing preview…</p>;
  return <Viewer filename={file.name} mimeType={mimeType} url={url} />;
}

function Viewer({ filename, mimeType, url }: { filename: string; mimeType: string; url: string }) {
  const [zoom, setZoom] = useState(100);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (!expanded) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setExpanded(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded]);
  const pdf = mimeType === "application/pdf";
  const image = ["image/jpeg", "image/png"].includes(mimeType);
  if (!pdf && !image) return <p className="payment-muted">Preview is not available for this file type. Open it in a compatible application.</p>;
  return <div className={`document-viewer${expanded ? " document-viewer-expanded" : ""}`}>
    <div className="document-viewer-toolbar" aria-label={`Preview controls for ${filename}`}>
      <strong>{filename}</strong>
      <button className="button button-secondary" type="button" aria-label="Zoom out" disabled={zoom <= 50} onClick={() => setZoom((value) => Math.max(50, value - 25))}><Minus size={15} /></button>
      <span aria-live="polite">{zoom}%</span>
      <button className="button button-secondary" type="button" aria-label="Zoom in" disabled={zoom >= 200} onClick={() => setZoom((value) => Math.min(200, value + 25))}><Plus size={15} /></button>
      <button className="button button-secondary" type="button" onClick={() => setExpanded((value) => !value)}>{expanded ? <><Minimize2 size={15} /> Minimize</> : <><Expand size={15} /> Maximize</>}</button>
      <a className="button button-secondary" target="_blank" rel="noopener noreferrer" href={url}>Open in new tab</a>
    </div>
    <div className="payment-preview document-preview-scroll">
      {pdf ? <iframe title={`Preview of ${filename}`} src={`${url}#zoom=${zoom}`} /> : <Image alt={`Preview of ${filename}`} src={url} width={900} height={700} unoptimized style={{ width: `${zoom}%`, maxWidth: "none", maxHeight: "none", height: "auto" }} />}
    </div>
  </div>;
}
