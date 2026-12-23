import type { FileDto } from "@ubyss/contract";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { BackIcon, CloseIcon, DownloadIcon, RightIcon } from "./icons";
import { useDialog } from "./overlay";

const control = "inline-flex h-9 min-w-9 shrink-0 items-center justify-center rounded-full bg-surface px-2 text-sm text-ink hover:bg-raised disabled:opacity-50";
const unavailable = "Preview unavailable. Download the file to open it on your device.";

export function PreviewButton({ file, children, className }: { file: FileDto; children: ReactNode; className: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" title={`Preview ${file.name}`} aria-label={`Preview ${file.name}`} aria-haspopup="dialog"
      className={className} onClick={() => setOpen(true)}>{children}</button>
    {open && <Viewer key={file.id} file={file} close={() => setOpen(false)} />}
  </>;
}

export function Viewer({ file, close, footer, text }: { file: FileDto; close: () => void; footer?: ReactNode; text?: string }) {
  const ref = useDialog(true, close);
  const [zoom, setZoom] = useState(0);
  const [failed, setFailed] = useState(false);
  const pdf = file.mimeType === "application/pdf";
  const image = file.kind === "image";
  const media = file.kind === "video" || file.kind === "audio";
  const fail = () => setFailed(true);
  const toggle = () => setZoom(z => z ? 0 : 100);
  return createPortal(
    <div ref={ref} role="dialog" aria-modal="true" aria-label={`Preview ${file.name}`} tabIndex={-1}
      className="fixed inset-x-0 bottom-0 top-[var(--bar-h)] z-[70] flex flex-col bg-black/90 [--tools:60px] sm:[--tools:68px] focus:outline-none"
      onClick={e => e.stopPropagation()}>
      <div className="flex h-[var(--tools)] shrink-0 items-center gap-1 p-3 sm:gap-2 sm:p-4">
        <span className="min-w-0 flex-1 truncate text-sm text-white" title={file.name}>{file.name}</span>
        {!failed && (image || pdf) && <>
          <button className={control} aria-label="Zoom out" disabled={zoom === 25} onClick={() => setZoom((zoom || 100) - 25)}>−</button>
          <button className={control} title={zoom ? "Fit to window" : "Actual size"} onClick={toggle}>{zoom ? zoom + "%" : "Fit"}</button>
          <button className={control} aria-label="Zoom in" disabled={zoom === 400} onClick={() => setZoom((zoom || 100) + 25)}>+</button>
        </>}
        {file.url && <a className={control} href={text === undefined ? file.url + "?download" : file.url} download={file.name} aria-label="Download file" title="Download"><DownloadIcon /></a>}
        <button className={control} aria-label="Close preview" title="Close (Esc)" onClick={close}><CloseIcon size={16} /></button>
      </div>
      <div className={`flex min-h-0 flex-1 overflow-auto overscroll-contain px-3 ${(image || media) && !footer ? "pb-[calc(var(--tools)+var(--bar-h))]" : "pb-4"}`} onClick={e => { if (e.target === e.currentTarget) close(); }}>
        {failed ? <p role="status" className="m-auto text-sm text-white">{unavailable}</p>
        : text !== undefined ? <pre className="mx-auto w-full max-w-4xl whitespace-pre-wrap rounded-lg bg-surface p-5 text-sm leading-relaxed text-ink [overflow-wrap:anywhere]">{text}</pre>
        : image ? <Picture file={file} zoom={zoom} toggle={toggle} fail={fail} />
        : media ? file.kind === "video"
          ? <video className="m-auto max-h-full max-w-full" controls src={file.url} onError={fail} />
          : <audio className="m-auto max-w-full" controls src={file.url} onError={fail} />
        : pdf ? <Pdf url={file.url} zoom={zoom} />
        : <TextFile file={file} />}
      </div>
      {footer}
    </div>, document.body);
}

function Picture({ file, zoom, toggle, fail }: { file: FileDto; zoom: number; toggle: () => void; fail: () => void }) {
  const [width, setWidth] = useState(file.width);
  return <button type="button" className={zoom ? "m-auto shrink-0 cursor-zoom-out" : "m-auto max-h-full max-w-full cursor-zoom-in"}
    aria-label={zoom ? "Fit image" : "Actual image size"} onClick={toggle}>
    <img src={file.url} alt={file.name} onLoad={e => setWidth(e.currentTarget.naturalWidth)} onError={fail}
      className={zoom ? "block max-w-none" : "block max-w-full object-contain"}
      style={zoom && width ? { width: width * zoom / 100 } : { maxHeight: "calc(100dvh - 2 * (var(--bar-h) + var(--tools)))" }} />
  </button>;
}

function TextFile({ file }: { file: FileDto }) {
  const [text, setText] = useState<string>();
  useEffect(() => {
    if (file.bytes > 2_000_000 || !/^(text\/|application\/(json|xml|yaml|x-ndjson)\b)/i.test(file.mimeType)) {
      setText(unavailable);
      return;
    }
    const controller = new AbortController();
    fetch(file.url, { signal: controller.signal }).then(response => {
      if (!response.ok) throw Error();
      return response.text();
    }).then(setText).catch(() => { if (!controller.signal.aborted) setText(unavailable); });
    return () => controller.abort();
  }, [file]);
  return <pre tabIndex={0} className="mx-auto w-full max-w-4xl overflow-auto whitespace-pre-wrap rounded-lg bg-surface p-5 font-mono text-sm leading-relaxed text-ink [overflow-wrap:anywhere]">{text ?? "Loading document…"}</pre>;
}

export function Pdf({ url, zoom, thumbnail = false }: { url: string; zoom: number; thumbnail?: boolean }) {
  const [doc, setDoc] = useState<import("pdfjs-dist").PDFDocumentProxy>();
  const [page, setPage] = useState(1);
  const [error, setError] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let stopped = false;
    let task: import("pdfjs-dist").PDFDocumentLoadingTask | undefined;
    async function load() {
      const [pdf, worker] = await Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")]);
      if (stopped) return;
      pdf.GlobalWorkerOptions.workerSrc = worker.default;
      task = pdf.getDocument({ url, enableXfa: false });
      const loaded = await task.promise;
      if (!stopped) setDoc(loaded);
    }
    void load().catch(() => { if (!stopped) setError(true); });
    return () => { stopped = true; void task?.destroy(); };
  }, [url]);
  useEffect(() => {
    const target = canvas.current;
    if (!doc || !target) return;
    let stopped = false;
    let rendering: import("pdfjs-dist").RenderTask | undefined;
    async function draw() {
      const sheet = await doc!.getPage(page);
      if (stopped) return;
      const unit = sheet.getViewport({ scale: 1 });
      const scale = Math.min(3, (thumbnail ? 480 : 4096) / Math.max(unit.width, unit.height));
      const viewport = sheet.getViewport({ scale });
      target!.width = viewport.width;
      target!.height = viewport.height;
      target!.style.width = thumbnail ? "100%" : zoom ? unit.width * zoom / 100 + "px" : "auto";
      rendering = sheet.render({ canvas: target!, viewport });
      await rendering.promise;
      sheet.cleanup();
    }
    void draw().catch(() => { if (!stopped) setError(true); });
    return () => { stopped = true; rendering?.cancel(); };
  }, [doc, page, zoom]);
  if (thumbnail) return !doc || error ? <span>PDF</span> :
    <canvas ref={canvas} aria-hidden="true" className="h-full object-cover object-top" />;
  if (!doc || error) return <p role="status" className="m-auto text-sm text-white">{error ? unavailable : "Loading PDF…"}</p>;
  return <div className="flex min-w-0 flex-1 flex-col gap-2">
    <div className="flex min-h-0 flex-1 overflow-auto">
      <canvas key={page} ref={canvas} aria-label={`Page ${page}`} className={zoom ? "m-auto shrink-0" : "m-auto max-h-full max-w-full object-contain"} />
    </div>
    <div className="flex items-center justify-center gap-3 text-sm text-white">
      <button className={control} disabled={page === 1} aria-label="Previous page" onClick={() => setPage(page - 1)}><BackIcon /></button>
      <span aria-live="polite">{page} of {doc.numPages}</span>
      <button className={control} disabled={page === doc.numPages} aria-label="Next page" onClick={() => setPage(page + 1)}><RightIcon /></button>
    </div>
  </div>;
}
