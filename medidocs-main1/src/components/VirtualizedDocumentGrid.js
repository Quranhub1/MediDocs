import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useWindowVirtualizer } from '@tanstack/react-virtual';

/**
 * Window-virtualized document grid. The grid virtualizes rows (not individual
 * cards), preserving the responsive 1/2/3-column layout while keeping large
 * Firestore document collections inexpensive to render.
 */
const VirtualizedDocumentGrid = ({ items, renderItem }) => {
  const listRef = useRef(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const [columns, setColumns] = useState(() => {
    if (typeof window === 'undefined') return 1;
    if (window.innerWidth >= 1280) return 3;
    if (window.innerWidth >= 640) return 2;
    return 1;
  });

  useLayoutEffect(() => {
    const measureListOffset = () => {
      const bounds = listRef.current?.getBoundingClientRect();
      setScrollMargin(bounds ? bounds.top + window.scrollY : 0);
    };
    measureListOffset();
    window.addEventListener('resize', measureListOffset, { passive: true });
    let resizeObserver = null;
    if (typeof ResizeObserver !== 'undefined' && listRef.current?.parentElement) {
      resizeObserver = new ResizeObserver(measureListOffset);
      resizeObserver.observe(listRef.current.parentElement);
    }
    return () => {
      window.removeEventListener('resize', measureListOffset);
      resizeObserver?.disconnect();
    };
  }, [items.length, columns]);

  useEffect(() => {
    const updateColumns = () => {
      setColumns(window.innerWidth >= 1280 ? 3 : window.innerWidth >= 640 ? 2 : 1);
    };
    window.addEventListener('resize', updateColumns, { passive: true });
    return () => window.removeEventListener('resize', updateColumns);
  }, []);

  const rows = useMemo(() => {
    const result = [];
    for (let index = 0; index < items.length; index += columns) {
      result.push(items.slice(index, index + columns));
    }
    return result;
  }, [items, columns]);

  const virtualizer = useWindowVirtualizer({
    count: rows.length,
    estimateSize: () => 440,
    overscan: 3,
    getItemKey: (index) => rows[index]?.[0]?.fullPath || rows[index]?.[0]?.id || index,
    scrollMargin
  });

  useLayoutEffect(() => {
    virtualizer.measure();
  }, [columns, virtualizer]);

  if (items.length <= 18) {
    return (
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-3">
        {items.map((item) => renderItem(item))}
      </div>
    );
  }

  return (
    <div ref={listRef} className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
      {virtualizer.getVirtualItems().map((virtualRow) => (
        <div
          key={virtualRow.key}
          data-index={virtualRow.index}
          ref={virtualizer.measureElement}
          className="absolute left-0 top-0 grid w-full grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-3"
          style={{ transform: `translateY(${virtualRow.start - scrollMargin}px)` }}
        >
          {rows[virtualRow.index].map((item) => renderItem(item))}
        </div>
      ))}
    </div>
  );
};

export default VirtualizedDocumentGrid;
