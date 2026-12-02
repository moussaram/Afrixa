import { useCallback, useState, type UIEvent, type ReactNode } from 'react';

interface VirtualListProps<T> {
  items: T[];
  height: number;
  itemSize: number;
  renderItem: (item: T, index: number) => ReactNode;
}

export const VirtualList = <T,>({ items, height, itemSize, renderItem }: VirtualListProps<T>) => {
  const [scrollTop, setScrollTop] = useState(0);
  const overscan = 3;
  const firstVisibleIndex = Math.max(0, Math.floor(scrollTop / itemSize) - overscan);
  const visibleCount = Math.ceil(height / itemSize) + overscan * 2;
  const endVisibleIndex = Math.min(items.length, firstVisibleIndex + visibleCount);
  const visibleItems = items.slice(firstVisibleIndex, endVisibleIndex);

  const handleScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    setScrollTop(event.currentTarget.scrollTop);
  }, []);

  return (
    <div
      role="list"
      onScroll={handleScroll}
      style={{ height, width: '100%', overflowY: 'auto', overflowX: 'hidden' }}
    >
      <div aria-hidden="true" style={{ height: firstVisibleIndex * itemSize }} />
      {visibleItems.map((item, offset) => {
        const index = firstVisibleIndex + offset;
        return (
          <div key={index} role="listitem" style={{ height: itemSize, overflow: 'hidden' }}>
            {renderItem(item, index)}
          </div>
        );
      })}
      <div aria-hidden="true" style={{ height: Math.max(0, items.length - endVisibleIndex) * itemSize }} />
    </div>
  );
};
