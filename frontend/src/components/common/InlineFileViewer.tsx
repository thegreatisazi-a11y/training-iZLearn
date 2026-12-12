import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent, ReactNode } from 'react';
import { ZoomIn, ZoomOut, ChevronLeft, ChevronRight, MoveHorizontal, Maximize2, Maximize, Minimize, Presentation, List } from 'lucide-react';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import DOMPurify from 'dompurify';
import { formatDate } from '@/lib/format';
import {
  BROWSER_PLAYABLE_VIDEO_EXTENSIONS,
  MATERIAL_AUDIO_EXTENSIONS,
  MATERIAL_IMAGE_EXTENSIONS,
  MATERIAL_TEXT_EXTENSIONS,
} from '@izlearn/shared';
import { api, apiError } from '@/lib/axios';
// import { renderXlsxInWorker, XlsxTooLargeError } from '@/lib/renderXlsx';

// pdfjs runs its parser/renderer off the main thread; point it at the bundled worker.
// (new URL(..., import.meta.url) is rewritten by Vite to an emitted asset URL.)
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();

/**
 * Extension → render strategy (all locked, view-only):
 *   - docx / xlsx → rendered IN-BROWSER (mammoth / read-excel-file). No server needed.
 *   - ppt / pptx / doc / xls → server-converted to PDF (LibreOffice). If conversion is
 *     unavailable, a graceful "download to view" panel is shown instead of an error, and
 *     the file auto-upgrades to an inline PDF preview whenever LibreOffice is available.
 // *   - pdf → pdf.js.
 // *   - doc / docx / ppt / pptx / xls → server-converted to PDF (LibreOffice) and shown in the
 // *     SAME locked pdf.js surface. Word goes through the server rather than being rendered as
 // *     continuous HTML so that it paginates, which is what makes the per-page reading control
 // *     enforceable. If conversion is unavailable, docx falls back to the in-browser HTML
 // *     renderer so the file stays viewable — and because the server cannot derive a page count
 // *     in that case either, coverage is skipped there and only the reading-time gate applies.
 // *   - xlsx → rendered NATIVELY, sheet by sheet, never converted. A spreadsheet is not a
 // *     paginated document (its pages exist only as print layout and split wide grids
 // *     mid-column), so the WORKSHEET is the reading unit instead of the page.
 *   - images / video / audio / text → native locked players.
 */
// Shared with the backend's reading gate (see NON_PAGINATED_MATERIAL_EXTENSIONS): a type the
// server gates but this viewer renders natively can never satisfy the end-of-document gate, and a
// type the server treats as media but this viewer has no branch for lands on the
// "preview unavailable" panel while the trainee is still credited for the time.
const IMAGE_EXTS: readonly string[] = MATERIAL_IMAGE_EXTENSIONS;
// Only containers a browser can really play go to the <video> element; .avi/.mkv fall through to
// the "preview unavailable — use Download" panel rather than a player that fails silently.
const VIDEO_EXTS: readonly string[] = BROWSER_PLAYABLE_VIDEO_EXTENSIONS;
const AUDIO_EXTS: readonly string[] = MATERIAL_AUDIO_EXTENSIONS;
const TEXT_EXTS: readonly string[] = MATERIAL_TEXT_EXTENSIONS;
/**
 * Rendered via the server LibreOffice→PDF endpoint.
 *
 * Presentations only. The legacy binaries .doc/.xls were dropped from this list AND from
 * ALLOWED_MATERIAL_EXTENSIONS: server-side conversion is the heavy path (it needs LibreOffice on
 * the API host, which the deployed service does not have — the endpoint answers 503), and neither
 * format can be rendered in the browser either, since mammoth reads .docx only and exceljs .xlsx
 * only. Modern .docx/.xlsx render in-browser with no server involvement.
 */
const SERVER_PDF_EXTS = ['ppt', 'pptx'];
// /** Rendered via the server LibreOffice→PDF endpoint. .xlsx is deliberately absent — it
 // *  renders natively (see above). Legacy .xls stays here: it can't be parsed in-browser. */
// const SERVER_PDF_EXTS = ['ppt', 'pptx', 'doc', 'xls', 'docx'];
// /** Office types that can still be rendered in-browser if the server conversion is down. */
// const OFFICE_HTML_FALLBACK_EXTS = ['docx'];

/**
 * In-app LOCKED file viewer (CR-32 + CR-MAT1). Fetches most protected materials as
 * blobs with the JWT header; same-origin video uses authenticated byte ranges.
 * Renders files inline as a controlled,
 * view-only surface for ALL roles — without any download, print, open-in-Drive, save,
 * or text-selection affordance. Supported types:
 *   - PDF and Office docs (doc/docx/ppt/pptx/xls/xlsx) → pdf.js. Office files are
 *     converted to PDF server-side (cached) and shown in the SAME locked surface.
 *   - images, video, audio → native locked players.
 *   - plain text/csv → read-only text.
 *
 * PDFs are rendered page-by-page to <canvas> via pdf.js (no text layer → nothing is
 * selectable/copyable and there is no native toolbar). The controls bar offers zoom
 * in/out, fit-width, fit-page and page next/prev, and the page indicator stays in sync
 * however the page changes — buttons, scrolling, or the keyboard arrow keys.
 */
export function InlineFileViewer({
  materialId,
  fileName = 'material',
  fileType,
  heightClass = 'h-[80vh]',
  onReady,
  onLastPage,
  // onPageChange,
}: {
  materialId: string;
  fileName?: string;
  fileType?: string;
  heightClass?: string;
  /** Fired once the file has finished loading and is visible — used by the reading
   *  gate so the read-time countdown only starts after the file is actually shown. */
  onReady?: (materialId: string) => void;
  /** Fired once when the LAST page of a paginated document has been reached (however the user
   *  got there — scrolling, the toolbar, arrow keys or jumping straight to the end). The reading
   *  gate uses this to unlock the read-and-understood declaration. Not per-page tracking. */
  onLastPage?: (materialId: string) => void;
  // /**
   // * Fired with the page currently on screen (and the document's total pages) whenever it
   // * changes — however it changed: scrolling, the toolbar, the arrow keys, or the slideshow.
   // * Only paginated documents emit this. The reading gate uses it to report page coverage;
   // * deciding WHEN a page counts as read is the server's job, not this component's.
   // */
  // onPageChange?: (materialId: string, page: number, numPages: number) => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const lastVideoActivity = useRef(0);

  // Image zoom controls (PDF has its own controls inside PdfDocViewer).
  const [zoomMode, setZoomMode] = useState<'fit-width' | 'fit-page' | 'custom'>('fit-width');
  const [zoomPct, setZoomPct] = useState(100);

  const ext = (fileType ?? fileName.split('.').pop() ?? '').toLowerCase();
  const isImage = IMAGE_EXTS.includes(ext);
  const isVideo = VIDEO_EXTS.includes(ext);
  const isAudio = AUDIO_EXTS.includes(ext);
  const isText = TEXT_EXTS.includes(ext);
  const isDocx = ext === 'docx';
  const isXlsx = ext === 'xlsx';
  const isPdf = ext === 'pdf';
  const usesServerPdf = SERVER_PDF_EXTS.includes(ext);
  // Video always streams through the native player (byte ranges: it starts playing after the
  // first few seconds arrive and fetches the rest as it plays or seeks), never as a whole Blob.
  const streamsVideo = isVideo;
  // // Set when the server conversion failed for a docx/xlsx, switching that file to the
  // // in-browser HTML renderer instead of showing an error.
  // const [officeHtmlFallback, setOfficeHtmlFallback] = useState(false);
  // const canFallBackToHtml = OFFICE_HTML_FALLBACK_EXTS.includes(ext);
  // const usesServerPdf = SERVER_PDF_EXTS.includes(ext) && !officeHtmlFallback;
  // PDFs and server-converted Office docs both render through the locked pdf.js viewer.
  const rendersAsPdf = isPdf || usesServerPdf;

  // // A new file starts on the server-PDF path again — a previous file's failed conversion
  // // must not force this one into the HTML fallback.
  // useEffect(() => {
    // setOfficeHtmlFallback(false);
  // }, [materialId]);
//
  useEffect(() => {
    let objectUrl: string | null = null;
    let cancelled = false;
    setLoading(true);
    setError('');
    setBlob(null);
    setUrl(null);
    // L-C4: reset the image zoom so a new file doesn't inherit the previous one's zoom.
    setZoomMode('fit-width');
    setZoomPct(100);
    // Presentations fetch the server-converted PDF. Video uses the browser player after a
    // scoped playback setup; other types use a Blob.
    const endpoint = usesServerPdf ? `/materials/${materialId}/view-pdf` : `/materials/${materialId}/download`;
    // // A docx/xlsx whose server conversion fails retries as in-browser HTML rather than
    // // erroring, so the trainee can always read the document.
    // let retryingAsHtml = false;
    const request = streamsVideo
      ? api.post(`/materials/${materialId}/playback`).then((res) => {
        if (cancelled) return;
        const { path, ticket } = (res.data?.data ?? {}) as { path?: string; ticket?: string };
        if (!path?.startsWith(`/api/materials/${encodeURIComponent(materialId)}/stream`)) throw new Error('Invalid video playback URL');
        // Same origin: the HttpOnly cookie set by /playback authorises the stream. A separate
        // API origin (e.g. frontend and API on different hosts) never receives that cookie
        // from a <video> request, so the material-scoped ticket travels in the URL instead.
        const apiOrigin = new URL(api.defaults.baseURL ?? '/api', window.location.href).origin;
        if (apiOrigin === window.location.origin) return setUrl(path);
        const streamUrl = new URL(path, apiOrigin);
        if (ticket) streamUrl.searchParams.set('t', ticket);
        setUrl(streamUrl.toString());
      })
      : api.get(endpoint, { responseType: 'blob' })
      .then((res) => {
        if (cancelled) return;
        const b = res.data as Blob;
        setBlob(b);
        objectUrl = URL.createObjectURL(b);
        setUrl(objectUrl);
      });
    request
      .catch((e) => {
        if (cancelled) return;
        setError(apiError(e));
        // A video that cannot start still settles readiness, so a read timer never waits forever.
        if (streamsVideo) onReady?.(materialId);
      })
      .finally(() => {
      // .catch((e) => {
        if (cancelled) return;
        // if (usesServerPdf && canFallBackToHtml) {
          // retryingAsHtml = true;
          // setOfficeHtmlFallback(true); // re-runs this effect against /download
          // return;
        // }
        // setError(apiError(e));
      // })
      // .finally(() => {
        // if (cancelled || retryingAsHtml) return;
        setLoading(false);
        // Loading has settled and the viewer now shows the file (or a fallback panel) —
        // signal readiness so consumers start their read-time timer only from this point,
        // never counting load time, and never deadlocking if a file can't be previewed.
        if (!streamsVideo) onReady?.(materialId);
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [materialId, usesServerPdf, streamsVideo]);

  if (loading)
    return (
      <div className="flex h-40 items-center justify-center text-sm text-slate-500">
        {usesServerPdf ? 'Preparing preview… (converting document)' : 'Loading preview…'}
      </div>
    );
  // A failed server conversion (e.g. LibreOffice unavailable) or any fetch error shows a
  // friendly download-to-view panel rather than a raw error.
  if (error) return <PreviewUnavailable message={error} heightClass={heightClass} />;
  if (!url) return null;

  const lockClass = 'select-none w-full';
  const lockStyle = { userSelect: 'none' as const };
  const onCtx = (e: MouseEvent) => e.preventDefault();

  const zoomIn = () => { setZoomMode('custom'); setZoomPct((p) => Math.min(400, (zoomMode === 'custom' ? p : 100) + 25)); };
  const zoomOut = () => { setZoomMode('custom'); setZoomPct((p) => Math.max(40, (zoomMode === 'custom' ? p : 100) - 25)); };

  if (rendersAsPdf) {
    // Presentations open in slideshow (one-slide-at-a-time) mode by default; any PDF can
    // still be switched into it from the toolbar.
    return <PdfDocViewer url={url} heightClass={heightClass} lockClass={lockClass} lockStyle={lockStyle} onCtx={onCtx} defaultSlideshow={ext === 'ppt' || ext === 'pptx'} onLastPage={onLastPage ? () => onLastPage(materialId) : undefined} />;
    // return (
      // <PdfDocViewer
        // url={url}
        // heightClass={heightClass}
        // lockClass={lockClass}
        // lockStyle={lockStyle}
        // onCtx={onCtx}
        // defaultSlideshow={ext === 'ppt' || ext === 'pptx'}
        // onPageChange={onPageChange ? (page, numPages) => onPageChange(materialId, page, numPages) : undefined}
      // />
    // );
  }

  if (isDocx || isXlsx) {
    return <OfficeHtmlViewer blob={blob} kind={isDocx ? 'docx' : 'xlsx'} heightClass={heightClass} lockClass={lockClass} lockStyle={lockStyle} onCtx={onCtx} onLastPage={onLastPage ? () => onLastPage(materialId) : undefined} />;
    // return (
      // <OfficeHtmlViewer
        // blob={blob}
        // kind={isDocx ? 'docx' : 'xlsx'}
        // heightClass={heightClass}
        // lockClass={lockClass}
        // lockStyle={lockStyle}
        // onCtx={onCtx}
        // onSheetChange={onPageChange ? (sheet, total) => onPageChange(materialId, sheet, total) : undefined}
      // />
    // );
  }

  if (isImage) {
    return (
      <div className={`flex flex-col ${heightClass} ${lockClass} rounded border border-slate-200`} style={lockStyle} onContextMenu={onCtx}>
        <div className="flex items-center gap-1 border-b border-slate-200 bg-slate-50 px-2 py-1">
          <button type="button" title="Zoom out" onClick={zoomOut} className="inline-flex h-7 items-center rounded px-2 text-slate-600 hover:bg-slate-100"><ZoomOut className="h-4 w-4" /></button>
          <span className="w-12 text-center text-xs tabular-nums text-slate-600">{zoomMode === 'custom' ? `${zoomPct}%` : '100%'}</span>
          <button type="button" title="Zoom in" onClick={zoomIn} className="inline-flex h-7 items-center rounded px-2 text-slate-600 hover:bg-slate-100"><ZoomIn className="h-4 w-4" /></button>
          <button type="button" title="Reset" onClick={() => { setZoomMode('fit-width'); setZoomPct(100); }} className="ml-1 inline-flex h-7 items-center rounded px-2 text-xs text-slate-600 hover:bg-slate-100">Reset</button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-2 text-center">
          <img
            alt={fileName}
            src={url}
            draggable={false}
            style={zoomMode === 'custom' ? { width: `${zoomPct}%` } : undefined}
            className={zoomMode === 'custom' ? 'mx-auto max-w-none' : 'mx-auto h-full max-w-full object-contain'}
          />
        </div>
      </div>
    );
  }

  if (isVideo) {
    return (
      <div className={`${lockClass} ${heightClass}`} style={lockStyle} onContextMenu={onCtx}>
        <video
          src={url}
          preload="metadata"
          controls
          controlsList="nodownload noplaybackrate"
          disablePictureInPicture
          onCanPlay={() => { if (streamsVideo) onReady?.(materialId); }}
          onTimeUpdate={(event) => {
            if (document.visibilityState !== 'visible' || event.currentTarget.paused) return;
            const now = Date.now();
            if (now - lastVideoActivity.current >= 30_000) {
              lastVideoActivity.current = now;
              window.dispatchEvent(new Event('izlearn:video-activity'));
            }
          }}
          onError={() => { setError('Video playback is unavailable. Please reopen the material.'); onReady?.(materialId); }}
          onContextMenu={onCtx}
          className="h-full w-full rounded border border-slate-200"
        />
      </div>
    );
  }

  if (isAudio) {
    return (
      <div className={`flex ${heightClass} ${lockClass} items-center justify-center rounded border border-slate-200 bg-slate-50`} style={lockStyle} onContextMenu={onCtx}>
        <audio src={url} controls controlsList="nodownload noplaybackrate" onContextMenu={onCtx} className="w-4/5 max-w-xl" />
      </div>
    );
  }

  if (isText) {
    return <TextFileViewer blob={blob} heightClass={heightClass} lockClass={lockClass} lockStyle={lockStyle} onCtx={onCtx} />;
  }

  return <PreviewUnavailable heightClass={heightClass} />;
}

/**
 * Friendly panel shown when a file can't be previewed inline (unsupported type, or a
 * server conversion that isn't available). Keeps the locked surface — it never exposes
 * the file; downloading (where permitted) is done from the surrounding page's controls.
 */
function PreviewUnavailable({ message, heightClass }: { message?: string; heightClass: string }) {
  return (
    <div className={`flex ${heightClass} items-center justify-center rounded border border-slate-200 bg-slate-50 p-6`}>
      <div className="max-w-md text-center">
        <p className="text-sm font-medium text-slate-700">Inline preview isn’t available for this file.</p>
        <p className="mt-1 text-xs text-slate-500">{message || 'Use the Download option (where permitted) to open it.'}</p>
      </div>
    </div>
  );
}

/**
 * Render an .xlsx workbook as HTML — EVERY worksheet, in tab order.
 *
 * Parsed with exceljs rather than read-excel-file. The previous implementation called
 * `readXlsxFile(blob)`, which returns only the FIRST worksheet, and threw on workbooks it could not
 * interpret — and since the caller swallowed the exception, any such workbook silently became
 * "Inline preview isn't available for this file. Use the Download option", which is what made
 * Excel look like it had no preview at all. exceljs reads the whole workbook and exposes typed cell
 * values, so dates, formulas and rich text render as their displayed value instead of "[object
 * Object]".
 */
async function xlsxToHtml(blob: Blob): Promise<string> {
  const ExcelJS = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await blob.arrayBuffer());

  const sheets = wb.worksheets.filter((ws) => ws.state !== 'hidden' && ws.state !== 'veryHidden');
  if (!sheets.length) return '';

  const parts = sheets.map((ws, i) => {
    const rows: unknown[][] = [];
    // rowCount/columnCount cover the used range; getCell fills gaps so ragged rows stay aligned.
    for (let r = 1; r <= ws.rowCount; r += 1) {
      const row = ws.getRow(r);
      const cells: unknown[] = [];
      for (let c = 1; c <= ws.columnCount; c += 1) cells.push(cellText(row.getCell(c).value));
      // Trim fully blank trailing rows rather than rendering hundreds of empty ones.
      if (cells.some((v) => String(v ?? '') !== '')) rows.push(cells);
    }
    const table = rows.length ? rowsToTableHtml(rows) : '<p style="font-size:12px;color:#94a3b8">(Empty sheet)</p>';
    // A workbook's sheets are all part of the same training document, so they are shown one after
    // another with headings rather than behind tabs — the trainee scrolls through the whole thing,
    // which is also what the end-of-document reading gate measures.
    const heading =
      sheets.length > 1
        ? `<h3 style="margin:${i === 0 ? '0' : '18px'} 0 6px;font-size:13px;font-weight:600;color:#334155">Sheet ${i + 1} of ${sheets.length} · ${escapeForHtml(ws.name)}</h3>`
        : '';
    return heading + table;
  });
  return parts.join('');
}

/** A cell's displayed text: exceljs yields objects for dates, formulas, rich text and links. */
function cellText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return formatDate(v); // IST, like every other date in the app
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (Array.isArray(o.richText)) return (o.richText as { text?: string }[]).map((t) => t.text ?? '').join('');
    if ('text' in o) return String(o.text ?? ''); // hyperlink cell
    if ('result' in o) return String(o.result ?? ''); // formula → cached result
    if ('error' in o) return String(o.error ?? '');
    return '';
  }
  return String(v);
}

const escapeForHtml = (v: unknown) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Convert a sheet's rows to a simple bordered HTML table. */
function rowsToTableHtml(rows: unknown[][]): string {
  if (!rows.length) return '';
  const esc = (v: unknown) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const [head, ...body] = rows;
  const headHtml = `<tr>${head.map((c) => `<th style="border:1px solid #cbd5e1;padding:6px;background:#f1f5f9;text-align:left">${esc(c)}</th>`).join('')}</tr>`;
  const bodyHtml = body.map((r) => `<tr>${r.map((c) => `<td style="border:1px solid #cbd5e1;padding:6px">${esc(c)}</td>`).join('')}</tr>`).join('');
  return `<table style="border-collapse:collapse;width:100%;font-size:12px">${headHtml}${bodyHtml}</table>`;
}

/**
 * Locked in-browser viewer for Word (.docx → mammoth) and Excel (.xlsx → read-excel-file).
 * Conversion runs client-side (no server/LibreOffice), the output HTML is sanitised with
 * DOMPurify, and the surface is view-only (no selection/copy). On failure it falls back to
 * the download-to-view panel.
 */
/**
 * Fires `onEnd` ONCE when the returned scroller reaches its bottom — the "last page" equivalent
 * for continuously-scrolling documents (docx/xlsx). Content that fits without scrolling counts as
 * already at the end. `ready` re-arms it when a new document finishes rendering.
 */
/**
 * Toolbar chrome shared by the PDF viewer and the Word/Excel viewer, so both bars are the same
 * control rather than two that merely look alike.
 */
function ToolbarBtn({ onClick, title, children, active, disabled }: { onClick: () => void; title: string; children: ReactNode; active?: boolean; disabled?: boolean }) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex h-7 items-center gap-1 rounded px-2 text-xs font-medium disabled:opacity-40 ${active ? 'bg-primary text-white' : 'text-slate-600 hover:bg-slate-100'}`}
    >
      {children}
    </button>
  );
}

const ToolbarDivider = () => <span className="mx-1 h-4 w-px bg-slate-200" />;

/** The toolbar's own row — identical padding, border and background in both viewers. */
const ToolbarRow = ({ children }: { children: ReactNode }) => (
  <div className="flex flex-wrap items-center gap-1 border-b border-slate-200 bg-slate-50 px-2 py-1">{children}</div>
);

/**
 * "Page [n] / N" where the number is typeable. Kept as its own component so the PDF viewer and the
 * Word/Excel viewer present page navigation identically.
 *
 * The box holds its own draft text while being edited so a half-typed number ("1" on the way to
 * "12") never triggers a jump; it commits on Enter or blur and snaps back to the real page if the
 * entry is out of range or not a number.
 */
function PageJump({ page, numPages, onGo }: { page: number; numPages: number; onGo: (n: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    const n = parseInt(draft ?? '', 10);
    setDraft(null);
    if (Number.isFinite(n) && n >= 1 && n <= Math.max(1, numPages)) onGo(n);
  };
  return (
    <span className="flex items-center gap-1 text-xs text-slate-600">
      <span>Page</span>
      <input
        type="text"
        inputMode="numeric"
        aria-label="Page number"
        title="Type a page number and press Enter"
        value={draft ?? String(page)}
        onChange={(e) => setDraft(e.target.value.replace(/[^\d]/g, ''))}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          } else if (e.key === 'Escape') {
            setDraft(null);
            e.currentTarget.blur();
          }
          // The viewer binds arrows/PageUp/Home to navigation; while typing they belong to the box.
          e.stopPropagation();
        }}
        className="h-6 w-10 rounded border border-slate-300 bg-white px-1 text-center tabular-nums outline-none focus:border-primary"
      />
      {numPages ? <span className="tabular-nums">/ {numPages}</span> : null}
    </span>
  );
}

function useReachedEnd(onEnd: (() => void) | undefined, ready: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  const onEndRef = useRef(onEnd);
  onEndRef.current = onEnd;
  const firedRef = useRef(false);
  useEffect(() => {
    firedRef.current = false;
  }, [ready]);
  useEffect(() => {
    const el = ref.current;
    if (!el || !onEndRef.current) return;
    const check = () => {
      if (firedRef.current) return;
      if (el.scrollHeight - el.scrollTop - el.clientHeight <= 8) {
        firedRef.current = true;
        onEndRef.current?.();
      }
    };
    check();
    el.addEventListener('scroll', check, { passive: true });
    return () => el.removeEventListener('scroll', check);
  }, [ready]);
  return ref;
}

function OfficeHtmlViewer({
  blob,
  kind,
  heightClass,
  lockClass,
  lockStyle,
  onCtx,
  onLastPage,
  // onSheetChange,
}: {
  blob: Blob | null;
  kind: 'docx' | 'xlsx';
  heightClass: string;
  lockClass: string;
  lockStyle: { userSelect: 'none' };
  onCtx: (e: MouseEvent) => void;
  /** Fired once when the bottom of the document has been reached (its "last page"). */
  onLastPage?: () => void;
  // /** Reports the worksheet on screen (1-based) and the total, for sheet-coverage tracking. */
  // onSheetChange?: (sheet: number, totalSheets: number) => void;
}) {
  const [html, setHtml] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [zoomPct, setZoomPct] = useState(100);
  // Page navigation for a continuously-scrolling document: a "page" is one viewport-full of the
  // rendered content (see the note by the toolbar).
  const [pageNo, setPageNo] = useState(1);
  const [pageCount, setPageCount] = useState(1);
  // End-of-document gate: reaching the bottom of this scroller is this format's "last page".
  const endScrollRef = useReachedEnd(onLastPage, html);

  const goToPage = useCallback(
    (n: number) => {
      const el = endScrollRef.current;
      if (!el || !el.clientHeight) return;
      const target = Math.min(Math.max(1, n), Math.max(1, Math.ceil(el.scrollHeight / el.clientHeight)));
      el.scrollTo({ top: (target - 1) * el.clientHeight, behavior: 'auto' });
      setPageNo(target);
    },
    [endScrollRef],
  );

  // Keep the page count and the current page in step with the rendered content, the zoom level and
  // the size of the surface (a resized pane changes how much fits on a "page").
  useEffect(() => {
    const el = endScrollRef.current;
    if (!el || html === null) return;
    const measure = () => {
      if (!el.clientHeight) return;
      setPageCount(Math.max(1, Math.ceil(el.scrollHeight / el.clientHeight)));
      setPageNo(Math.min(Math.max(1, Math.floor(el.scrollTop / el.clientHeight) + 1), Math.max(1, Math.ceil(el.scrollHeight / el.clientHeight))));
    };
    measure();
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        measure();
      });
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      el.removeEventListener('scroll', onScroll);
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [html, zoomPct, endScrollRef]);
  // // Set when the workbook is too big to render as a DOM table — see XLSX_INLINE_MAX_*.
  // const [tooLarge, setTooLarge] = useState<string>('');
  // const scrollRef = useRef<HTMLDivElement>(null);
  // const onSheetChangeRef = useRef(onSheetChange);
  // onSheetChangeRef.current = onSheetChange;
  useEffect(() => {
    let cancelled = false;
    if (!blob) return;
    // setTooLarge(''); // a new file gets a fresh verdict
    // setFailed(false);
    // // Aborting terminates the worker, so navigating away from a slow workbook stops the work
    // // rather than leaving it running.
    // const ac = new AbortController();
    (async () => {
      try {
        let out = '';
        if (kind === 'docx') {
          const mammoth = await import('mammoth');
          const arrayBuffer = await blob.arrayBuffer();
          out = (await mammoth.convertToHtml({ arrayBuffer })).value;
        } else {
          out = await xlsxToHtml(blob);
          // // Parsed, ordered and rendered to markup on a WORKER thread — see xlsxWorker.ts for
          // // why (read-excel-file only offloads the unzip; the sheet-XML parse would otherwise
          // // run here and freeze the UI). Sanitising stays on this thread: it needs a document.
          // out = (await renderXlsxInWorker(blob, ac.signal)).html;
        }
        if (!cancelled) setHtml(out || '<p>(Empty document)</p>');
      } catch (e) {
        // Log the reason: this failure surfaces to the trainee only as "download it to view", so a
        // swallowed exception left the cause invisible and the problem undiagnosable.
        console.error(`[InlineFileViewer] ${kind} preview failed`, e);
        if (!cancelled) setFailed(true);
      // } catch (e) {
        // if (cancelled || (e instanceof DOMException && e.name === 'AbortError')) return;
        // // Over-limit is guidance, not a failure — it gets its own explanatory panel.
        // if (e instanceof XlsxTooLargeError) setTooLarge(e.message);
        // else setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
      // ac.abort();
    };
  }, [blob, kind]);

  // /**
   // * Report the worksheet currently on screen as the trainee scrolls. Mirrors the PDF viewer's
   // * page sync (nearest section above a marker set 35% down the viewport) so "which unit am I
   // * on" behaves the same whether the material paginates or is a continuous workbook.
   // */
  // useEffect(() => {
    // const el = scrollRef.current;
    // if (!el || html === null || !onSheetChangeRef.current) return;
    // const sections = Array.from(el.querySelectorAll<HTMLElement>('[data-sheet-index]'));
    // if (!sections.length) return;
    // const total = sections.length;
//
    // let last = 0;
    // const report = () => {
      // const marker = el.scrollTop + el.clientHeight * 0.35;
      // let cur = 1;
      // for (const s of sections) {
        // if (s.offsetTop <= marker) cur = Number(s.dataset.sheetIndex) || cur;
        // else break;
      // }
      // if (cur !== last) {
        // last = cur;
        // onSheetChangeRef.current?.(cur, total);
      // }
    // };
    // report(); // credit the sheet already visible on open
//
    // let raf = 0;
    // const onScroll = () => {
      // if (raf) return;
      // raf = requestAnimationFrame(() => {
        // raf = 0;
        // report();
      // });
    // };
    // el.addEventListener('scroll', onScroll, { passive: true });
    // return () => {
      // el.removeEventListener('scroll', onScroll);
      // if (raf) cancelAnimationFrame(raf);
    // };
  // }, [html]);
//
  // if (tooLarge) return <PreviewUnavailable heightClass={heightClass} message={`${tooLarge} Download it to view the full workbook.`} />;
  if (failed) return <PreviewUnavailable heightClass={heightClass} message="This document couldn’t be rendered. Download it to view." />;
  if (html === null) return <div className="flex h-40 items-center justify-center text-sm text-slate-500">Rendering preview…</div>;

  const zoomIn = () => { setZoomPct((p) => Math.min(400, p + 25)); };
  const zoomOut = () => { setZoomPct((p) => Math.max(40, p - 25)); };

  return (
    <div className={`flex flex-col ${heightClass} ${lockClass} rounded border border-slate-200 bg-white`} style={lockStyle} onContextMenu={onCtx}>
      {/* Built from the same ToolbarRow / ToolbarBtn / PageJump pieces as the PDF viewer, so the
          two bars are identical rather than lookalikes.
          NOTE on pages: .docx is rendered as continuous HTML, which carries no Word page breaks,
          and a worksheet has none either — so a "page" here is one viewport-full of the rendered
          document. Stable and navigable, but not necessarily the page numbers Word would print. */}
      <ToolbarRow>
        <ToolbarBtn onClick={zoomOut} title="Zoom out"><ZoomOut className="h-4 w-4" /></ToolbarBtn>
        <span className="w-12 text-center text-xs tabular-nums text-slate-600">{zoomPct}%</span>
        <ToolbarBtn onClick={zoomIn} title="Zoom in"><ZoomIn className="h-4 w-4" /></ToolbarBtn>
        <ToolbarDivider />
        {/* Fit width is this format's natural state — HTML reflows to the pane — so the button
            returns to 100% and shows as active there. */}
        <ToolbarBtn onClick={() => setZoomPct(100)} title="Fit width" active={zoomPct === 100}><MoveHorizontal className="h-4 w-4" /> Width</ToolbarBtn>
        <ToolbarDivider />
        <ToolbarBtn onClick={() => goToPage(pageNo - 1)} title="Previous page" disabled={pageNo <= 1}><ChevronLeft className="h-4 w-4" /></ToolbarBtn>
        <PageJump page={pageNo} numPages={pageCount} onGo={goToPage} />
        <ToolbarBtn onClick={() => goToPage(pageNo + 1)} title="Next page" disabled={pageNo >= pageCount}><ChevronRight className="h-4 w-4" /></ToolbarBtn>
      </ToolbarRow>
      <div ref={endScrollRef} className="min-h-0 flex-1 overflow-auto">
        <div
          className="prose prose-sm max-w-none p-4 text-slate-800"
          style={{ zoom: zoomPct === 100 ? undefined : `${zoomPct}%` }}
          dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(html) }}
        />
      </div>
    </div>
  );
}

/** Read-only text/CSV surface — reads the fetched blob and renders it locked (no copy). */
function TextFileViewer({
  blob,
  heightClass,
  lockClass,
  lockStyle,
  onCtx,
}: {
  blob: Blob | null;
  heightClass: string;
  lockClass: string;
  lockStyle: { userSelect: 'none' };
  onCtx: (e: MouseEvent) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!blob) return;
    blob.text().then((t) => !cancelled && setText(t)).catch(() => !cancelled && setText('Unable to read file.'));
    return () => {
      cancelled = true;
    };
  }, [blob]);
  return (
    <div className={`${heightClass} ${lockClass} overflow-auto rounded border border-slate-200 bg-white`} style={lockStyle} onContextMenu={onCtx}>
      <pre className="whitespace-pre-wrap break-words p-4 text-xs text-slate-700">{text ?? 'Loading…'}</pre>
    </div>
  );
}

type ZoomMode = 'fit-width' | 'fit-page' | 'custom';

/**
 * Locked PDF surface: every page is rendered to a <canvas> (no text/annotation layer,
 * so nothing is selectable, copyable or downloadable). The "Page X / N" indicator is
 * kept in sync no matter how the page changes — toolbar buttons, scrolling, or the
 * keyboard arrow keys (which the iframe-based native viewer could not report back).
 */
function PdfDocViewer({
  url,
  heightClass,
  lockClass,
  lockStyle,
  onCtx,
  defaultSlideshow,
  onLastPage,
  // onPageChange,
}: {
  url: string;
  heightClass: string;
  lockClass: string;
  lockStyle: { userSelect: 'none' };
  onCtx: (e: MouseEvent) => void;
  /** Start in one-slide-at-a-time presentation mode (used for ppt/pptx). */
  defaultSlideshow?: boolean;
  /** Fired once when the last page has been reached (see InlineFileViewer.onLastPage). */
  onLastPage?: () => void;
  // /** Reports the page on screen (and the total) for the page-coverage reading control. */
  // onPageChange?: (page: number, numPages: number) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const pageElsRef = useRef<(HTMLDivElement | null)[]>([]);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [base, setBase] = useState<{ w: number; h: number } | null>(null); // page 1 dims at scale 1
  const [box, setBox] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [page, setPage] = useState(1);
  const [zoomMode, setZoomMode] = useState<ZoomMode>('fit-width');
  const [zoomPct, setZoomPct] = useState(100);
  const [error, setError] = useState('');

  // Load the document (and read page 1's intrinsic size to drive fit-width/fit-page).
  useEffect(() => {
    let cancelled = false;
    const task = pdfjsLib.getDocument({ url });
    setDoc(null);
    setNumPages(0);
    setPage(1);
    setError('');
    task.promise
      .then(async (pdf) => {
        if (cancelled) return;
        setDoc(pdf);
        setNumPages(pdf.numPages);
        pageElsRef.current = new Array(pdf.numPages).fill(null);
        const p1 = await pdf.getPage(1);
        const vp = p1.getViewport({ scale: 1 });
        if (!cancelled) setBase({ w: vp.width, h: vp.height });
      })
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : 'Failed to load PDF.'));
    return () => {
      cancelled = true;
      task.destroy().catch(() => undefined);
    };
  }, [url]);

  // Fire ONCE when the last page is reached, however the user got there (scroll, toolbar, keys,
  // or jumping straight to the end). Held in a ref so an inline arrow function from the caller
  // doesn't re-trigger this on every render; `firedLastPageRef` keeps it single-shot per document.
  const onLastPageRef = useRef(onLastPage);
  onLastPageRef.current = onLastPage;
  const firedLastPageRef = useRef(false);
  useEffect(() => {
    // New document loaded → allow the callback to fire again.
    firedLastPageRef.current = false;
  }, [url]);
  const fireLastPage = useCallback(() => {
    if (firedLastPageRef.current) return;
    firedLastPageRef.current = true;
    onLastPageRef.current?.();
  }, []);
  useEffect(() => {
    if (numPages > 0 && page >= numPages) fireLastPage();
  }, [page, numPages, fireLastPage]);
  // Safety net: the page indicator tracks the page under a marker 35% down the viewport, so a
  // final page shorter than that never becomes "current" even when the user is at the very
  // bottom. Treat reaching the bottom of the scroller as reaching the end of the document.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || numPages === 0) return;
    const check = () => {
      if (el.scrollHeight - el.scrollTop - el.clientHeight <= 8) fireLastPage();
    };
    check(); // a document that fits without scrolling is already fully shown
    el.addEventListener('scroll', check, { passive: true });
    return () => el.removeEventListener('scroll', check);
  }, [numPages, fireLastPage]);

  // Track the scroll viewport size to compute fit scales.
  //
  // Fit-width is a feedback loop waiting to happen: pages are rendered at the measured width,
  // and if any ancestor sizes itself to its content (a `1fr` grid track, a flex item without
  // `min-w-0`) a page wider than page 1 widens the box, which raises the scale, which widens
  // the page… That is how the course player reached 1600–3000%. The real fix is
  // `contain: inline-size` on this component's root (below); this measure is a second guard —
  // whole pixels only, and sub-2px changes (rounding, a scrollbar edge) are ignored.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      const w = Math.round(el.clientWidth);
      const h = Math.round(el.clientHeight);
      setBox((prev) => (Math.abs(prev.w - w) < 2 && Math.abs(prev.h - h) < 2 ? prev : { w, h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const scale = useMemo(() => {
    if (!base) return 1;
    const padW = 24; // matches the px-3 padding around the page column
    if (zoomMode === 'custom') return zoomPct / 100;
    // Capped at 400%, the same ceiling as manual zoom-in, so a layout bug can never run away.
    const fitW = box.w > 0 ? Math.min(4, (box.w - padW) / base.w) : 1;
    if (zoomMode === 'fit-width') return Math.max(0.1, fitW);
    const fitH = box.h > 0 ? (box.h - padW) / base.h : 1;
    return Math.max(0.1, Math.min(fitW, fitH)); // fit-page
  }, [base, box, zoomMode, zoomPct]);

  // ---- Slideshow / presentation mode (one slide at a time; default for ppt/pptx) ----
  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [slideshow, setSlideshow] = useState(!!defaultSlideshow);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [stageBox, setStageBox] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  // Measure the stage so a single slide is scaled to fit inside it (contain).
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el || !slideshow) return;
    const measure = () => setStageBox({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [slideshow, isFullscreen]);

  const slideScale = useMemo(() => {
    if (!base) return 1;
    const pad = 32;
    const fitW = stageBox.w > 0 ? (stageBox.w - pad) / base.w : 1;
    const fitH = stageBox.h > 0 ? (stageBox.h - pad) / base.h : 1;
    return Math.max(0.1, Math.min(fitW, fitH));
  }, [base, stageBox]);

  const toggleFullscreen = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void el.requestFullscreen?.().catch(() => undefined);
  }, []);

  useEffect(() => {
    const onFs = () => setIsFullscreen(document.fullscreenElement === containerRef.current);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  // Focus the stage on entering slideshow so the arrow keys work immediately.
  useEffect(() => {
    if (slideshow) containerRef.current?.focus();
  }, [slideshow]);

  const goSlide = useCallback((n: number) => setPage(Math.min(Math.max(1, n), Math.max(1, numPages))), [numPages]);

  const onSlideKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowDown':
      case 'PageDown':
      case ' ':
        e.preventDefault();
        goSlide(page + 1);
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
      case 'PageUp':
        e.preventDefault();
        goSlide(page - 1);
        break;
      case 'Home':
        e.preventDefault();
        goSlide(1);
        break;
      case 'End':
        e.preventDefault();
        goSlide(numPages);
        break;
      case 'f':
      case 'F':
        e.preventDefault();
        toggleFullscreen();
        break;
      case 'Escape':
        if (!document.fullscreenElement) setSlideshow(false);
        break;
      default:
        break;
    }
  };

  // Scrolling (wheel/trackpad/drag) → update the page indicator to the page nearest the top.
  const syncPageFromScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const marker = el.scrollTop + el.clientHeight * 0.35;
    let cur = 1;
    const els = pageElsRef.current;
    for (let i = 0; i < els.length; i++) {
      const p = els[i];
      if (p && p.offsetTop <= marker) cur = i + 1;
      else if (p) break;
    }
    setPage((prev) => (prev === cur ? prev : cur));
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        syncPageFromScroll();
      });
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [syncPageFromScroll, numPages]);

  const goToPage = useCallback(
    (n: number) => {
      const target = Math.min(Math.max(1, n), Math.max(1, numPages));
      const el = scrollRef.current;
      const pageEl = pageElsRef.current[target - 1];
      if (el && pageEl) el.scrollTo({ top: pageEl.offsetTop, behavior: 'auto' });
      setPage(target);
    },
    [numPages],
  );

  // Keyboard arrows / page-up-down / home-end navigate pages and keep the indicator in sync.
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowRight':
      case 'PageDown':
      case ' ':
        e.preventDefault();
        goToPage(page + 1);
        break;
      case 'ArrowUp':
      case 'ArrowLeft':
      case 'PageUp':
        e.preventDefault();
        goToPage(page - 1);
        break;
      case 'Home':
        e.preventDefault();
        goToPage(1);
        break;
      case 'End':
        e.preventDefault();
        goToPage(numPages);
        break;
      default:
        break;
    }
  };

  const zoomIn = () => {
    setZoomMode('custom');
    setZoomPct((p) => Math.min(400, (zoomMode === 'custom' ? p : Math.round(scale * 100)) + 25));
  };
  const zoomOut = () => {
    setZoomMode('custom');
    setZoomPct((p) => Math.max(40, (zoomMode === 'custom' ? p : Math.round(scale * 100)) - 25));
  };

  // Presentation mode: a single slide fills a dark stage, with prev/next (buttons +
  // arrow keys), a slide counter and fullscreen. Still fully locked (canvas render, no
  // text layer, no context menu → nothing selectable/downloadable).
  if (slideshow) {
    return (
      <div
        ref={containerRef}
        tabIndex={0}
        onKeyDown={onSlideKey}
        onContextMenu={onCtx}
        style={lockStyle}
        className={`flex flex-col ${isFullscreen ? 'h-screen w-screen' : heightClass} ${lockClass} overflow-hidden rounded border border-slate-800 bg-slate-900 outline-none`}
      >
        <div className="flex items-center justify-between gap-2 border-b border-slate-700 bg-slate-800 px-2 py-1">
          <button type="button" onClick={() => setSlideshow(false)} title="Exit slideshow (Esc)" className="inline-flex h-7 items-center gap-1 rounded px-2 text-xs font-medium text-slate-200 hover:bg-slate-700">
            <List className="h-4 w-4" /> Exit
          </button>
          <span className="text-xs tabular-nums text-slate-300">Slide {page}{numPages ? ` / ${numPages}` : ''}</span>
          <button type="button" onClick={toggleFullscreen} title={isFullscreen ? 'Exit fullscreen (f)' : 'Fullscreen (f)'} className="inline-flex h-7 items-center gap-1 rounded px-2 text-xs font-medium text-slate-200 hover:bg-slate-700">
            {isFullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
          </button>
        </div>
        <div ref={stageRef} className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden">
          {error ? (
            <div className="p-4 text-sm text-red-300">{error}</div>
          ) : !doc || !base ? (
            <div className="text-sm text-slate-400">Loading…</div>
          ) : (
            <PdfPage doc={doc} pageNumber={page} scale={slideScale} registerEl={() => undefined} />
          )}
          <button
            type="button"
            onClick={() => goSlide(page - 1)}
            disabled={page <= 1}
            title="Previous slide"
            className="absolute left-3 top-1/2 -translate-y-1/2 rounded-full bg-slate-800/70 p-2 text-white transition hover:bg-slate-700 disabled:pointer-events-none disabled:opacity-30"
          >
            <ChevronLeft className="h-6 w-6" />
          </button>
          <button
            type="button"
            onClick={() => goSlide(page + 1)}
            disabled={numPages > 0 && page >= numPages}
            title="Next slide"
            className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full bg-slate-800/70 p-2 text-white transition hover:bg-slate-700 disabled:pointer-events-none disabled:opacity-30"
          >
            <ChevronRight className="h-6 w-6" />
          </button>
        </div>
      </div>
    );
  }

  return (
    // Never let the rendered pages decide this box's width (see the measure effect above).
    // `contain: inline-size` removes the pages from the box's intrinsic width, so no ancestor —
    // grid track, flex item, whatever a host page wraps it in — can grow to fit them. Without
    // it, a document whose later pages are wider than page 1 (a landscape page, mixed slide
    // sizes) ran away: fit-width scales to page 1, the wider page overflowed, the host column
    // grew to fit it, the measured width rose, and the scale rose again, without end.
    <div className={`flex w-full min-w-0 max-w-full flex-col [contain:inline-size] ${heightClass} ${lockClass} rounded border border-slate-200`} style={lockStyle} onContextMenu={onCtx}>
      <ToolbarRow>
        <ToolbarBtn onClick={zoomOut} title="Zoom out"><ZoomOut className="h-4 w-4" /></ToolbarBtn>
        <span className="w-12 text-center text-xs tabular-nums text-slate-600">{Math.round(scale * 100)}%</span>
        <ToolbarBtn onClick={zoomIn} title="Zoom in"><ZoomIn className="h-4 w-4" /></ToolbarBtn>
        <ToolbarDivider />
        <ToolbarBtn onClick={() => setZoomMode('fit-width')} title="Fit width" active={zoomMode === 'fit-width'}><MoveHorizontal className="h-4 w-4" /> Width</ToolbarBtn>
        <ToolbarBtn onClick={() => setZoomMode('fit-page')} title="Fit page" active={zoomMode === 'fit-page'}><Maximize2 className="h-4 w-4" /> Page</ToolbarBtn>
        <ToolbarDivider />
        <ToolbarBtn onClick={() => goToPage(page - 1)} title="Previous page" disabled={page <= 1}><ChevronLeft className="h-4 w-4" /></ToolbarBtn>
        {/* Typing a page number jumps straight to it — paging through a long document one click at
            a time is unusable. Commits on Enter or blur, and reverts to the current page if the
            entry is out of range or not a number. */}
        <PageJump page={page} numPages={numPages} onGo={goToPage} />
        <ToolbarBtn onClick={() => goToPage(page + 1)} title="Next page" disabled={numPages > 0 && page >= numPages}><ChevronRight className="h-4 w-4" /></ToolbarBtn>
        <ToolbarDivider />
        <ToolbarBtn onClick={() => setSlideshow(true)} title="Slideshow (present one slide at a time)"><Presentation className="h-4 w-4" /> Slideshow</ToolbarBtn>
      </ToolbarRow>
      <div ref={scrollRef} tabIndex={0} onKeyDown={onKeyDown} className="min-h-0 min-w-0 flex-1 overflow-auto bg-slate-100 outline-none">
        {error ? (
          <div className="p-4 text-sm text-red-600">{error}</div>
        ) : !doc ? (
          <div className="flex h-full items-center justify-center text-sm text-slate-500">Loading PDF…</div>
        ) : (
          <div className="relative flex flex-col items-center gap-3 px-3 py-3">
            {Array.from({ length: numPages }, (_, i) => (
              <PdfPage
                key={i + 1}
                doc={doc}
                pageNumber={i + 1}
                scale={scale}
                registerEl={(el) => {
                  pageElsRef.current[i] = el;
                }}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** Renders a single PDF page to a canvas at the given scale (re-renders on scale change). */
function PdfPage({
  doc,
  pageNumber,
  scale,
  registerEl,
}: {
  doc: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  registerEl: (el: HTMLDivElement | null) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);

  useEffect(() => {
    registerEl(wrapRef.current);
    return () => registerEl(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let cancelled = false;
    let renderTask: ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['render']> | null = null;
    doc.getPage(pageNumber).then((p) => {
      if (cancelled) return;
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      if (!canvas || !ctx) return;
      const dpr = window.devicePixelRatio || 1;
      const viewport = p.getViewport({ scale });
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      setSize({ w: Math.floor(viewport.width), h: Math.floor(viewport.height) });
      renderTask = p.render({
        canvasContext: ctx,
        viewport,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
      });
      renderTask.promise.catch(() => undefined); // cancellation throws — ignore
    });
    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [doc, pageNumber, scale]);

  return (
    <div
      ref={wrapRef}
      className="bg-white shadow-sm"
      style={size ? { width: size.w, height: size.h } : { width: '100%', height: 400 }}
    >
      <canvas ref={canvasRef} draggable={false} style={size ? { width: size.w, height: size.h } : undefined} />
    </div>
  );
}
