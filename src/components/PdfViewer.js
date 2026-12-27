import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';

// PDF.js is served as static files (see scripts/copy-pdfjs.js), so the CRA
// bundler does not need to process it.
const PDFJS_PATH = '/lib/pdfjs/';
const loadPdfJs = async () => {
  const pdfjs = await import(/* webpackIgnore: true */ '/lib/pdfjs/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_PATH + 'pdf.worker.min.mjs';
  return pdfjs;
};

// Only pages near the screen are drawn, to save memory on small phones.
const PdfPage = ({ pdf, number, width, defaultRatio, rootRef, onError }) => {
  const holderRef = useRef(null);
  const [visible, setVisible] = useState(false);
  const [ratio, setRatio] = useState(defaultRatio);

  useEffect(() => {
    if (!window.IntersectionObserver) {
      setVisible(true);
      return undefined;
    }
    const observer = new IntersectionObserver(
      ([entry]) => setVisible(entry.isIntersecting),
      { root: rootRef.current, rootMargin: '100% 0px' }
    );
    observer.observe(holderRef.current);
    return () => observer.disconnect();
  }, [rootRef]);

  useEffect(() => {
    if (!visible) return undefined;
    const holder = holderRef.current;
    let cancelled = false;
    let task = null;

    const draw = async () => {
      const page = await pdf.getPage(number);
      if (cancelled) return;
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: width / base.width });
      const density = Math.min(window.devicePixelRatio || 1, 2);
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width * density);
      canvas.height = Math.floor(viewport.height * density);
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      setRatio(base.height / base.width);
      holder.appendChild(canvas);
      task = page.render({ canvas, viewport, transform: [density, 0, 0, density, 0, 0] });
      await task.promise;
    };

    draw().catch((error) => {
      if (!cancelled) onError(error);
    });

    return () => {
      cancelled = true;
      task?.cancel();
      holder.textContent = '';
    };
  }, [visible, pdf, number, width, onError]);

  return (
    <div
      ref={holderRef}
      className="mx-auto mb-3 bg-white shadow-lg"
      style={{ width, height: width * ratio }}
    />
  );
};

// `source` is { data: ArrayBuffer } or { url }. Zoom 100 means fit to width.
const PdfViewer = forwardRef(({ source, zoom, initialPage, onLoad, onPageChange, onError }, apiRef) => {
  const scrollRef = useRef(null);
  const pageRef = useRef(1);
  const [pdfState, setPdfState] = useState(null);
  const [baseWidth, setBaseWidth] = useState(0);
  const callbacks = useRef({});
  callbacks.current = { onLoad, onPageChange, onError };
  const initialPageRef = useRef(initialPage);

  const reportError = useRef((error) => callbacks.current.onError(error)).current;

  const goToPage = useRef((number) => {
    const container = scrollRef.current;
    const page = container?.firstChild?.children[number - 1];
    if (page) container.scrollTop = page.offsetTop;
  }).current;

  useImperativeHandle(apiRef, () => ({ goToPage }), [goToPage]);

  useEffect(() => {
    const measure = () => setBaseWidth(Math.max(200, (scrollRef.current?.clientWidth || 0) - 16));
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let loadingTask = null;

    const open = async () => {
      const pdfjs = await loadPdfJs();
      if (cancelled) return;
      loadingTask = pdfjs.getDocument({
        // PDF.js takes ownership of the bytes, so hand it a copy.
        ...(source.data ? { data: new Uint8Array(source.data.slice(0)) } : { url: source.url }),
        cMapUrl: PDFJS_PATH + 'cmaps/',
        cMapPacked: true,
        standardFontDataUrl: PDFJS_PATH + 'standard_fonts/',
        wasmUrl: PDFJS_PATH + 'wasm/',
        iccUrl: PDFJS_PATH + 'iccs/'
      });
      const pdf = await loadingTask.promise;
      const first = await pdf.getPage(1);
      if (cancelled) return;
      const viewport = first.getViewport({ scale: 1 });
      setPdfState({ pdf, ratio: viewport.height / viewport.width });
      callbacks.current.onLoad(pdf.numPages);
    };

    open().catch((error) => {
      if (!cancelled) reportError(error);
    });

    return () => {
      cancelled = true;
      loadingTask?.destroy();
    };
  }, [source, reportError]);

  // Return to the last page read, and keep the place when zooming.
  useEffect(() => {
    if (!pdfState) return;
    const target = initialPageRef.current || pageRef.current;
    initialPageRef.current = 0;
    goToPage(Math.min(target, pdfState.pdf.numPages));
  }, [pdfState, zoom, baseWidth, goToPage]);

  const handleScroll = () => {
    const container = scrollRef.current;
    const pages = container.firstChild?.children;
    if (!pages?.length) return;
    const middle = container.scrollTop + container.clientHeight / 2;
    let current = 1;
    for (let index = 0; index < pages.length; index += 1) {
      if (pages[index].offsetTop > middle) break;
      current = index + 1;
    }
    if (current !== pageRef.current) {
      pageRef.current = current;
      callbacks.current.onPageChange(current);
    }
  };

  const width = Math.round(baseWidth * (zoom / 100));

  return (
    <div ref={scrollRef} onScroll={handleScroll} className="relative h-full w-full overflow-auto p-2">
      {pdfState && width > 0 && (
        <div className="w-max min-w-full">
          {Array.from({ length: pdfState.pdf.numPages }, (_, index) => (
            <PdfPage
              key={index + 1}
              pdf={pdfState.pdf}
              number={index + 1}
              width={width}
              defaultRatio={pdfState.ratio}
              rootRef={scrollRef}
              onError={reportError}
            />
          ))}
        </div>
      )}
    </div>
  );
});

export default PdfViewer;
