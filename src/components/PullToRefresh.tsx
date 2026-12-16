import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Loader2, ArrowDown } from "lucide-react";

interface PullToRefreshProps {
  onRefresh: () => Promise<unknown> | void;
  children: ReactNode;
  threshold?: number;
  disabled?: boolean;
  className?: string;
}

export function PullToRefresh({
  onRefresh,
  children,
  threshold = 72,
  disabled = false,
  className = "",
}: PullToRefreshProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const startYRef = useRef<number | null>(null);
  const startXRef = useRef<number | null>(null);
  const pullingRef = useRef(false);

  const [pullDistance, setPullDistance] = useState(0);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const maxPull = threshold * 1.6;

  const getScrollTop = useCallback(() => {
    const el = containerRef.current;
    if (el && el.scrollHeight > el.clientHeight && el.scrollTop > 0) {
      return el.scrollTop;
    }
    return window.scrollY || document.documentElement.scrollTop || 0;
  }, []);

  const handleTouchStart = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      if (disabled || isRefreshing) return;
      if (e.touches.length !== 1) return;
      if (getScrollTop() > 2) return;

      startYRef.current = e.touches[0].clientY;
      startXRef.current = e.touches[0].clientX;
      pullingRef.current = false;
    },
    [disabled, isRefreshing, getScrollTop],
  );

  const handleTouchMove = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      if (disabled || isRefreshing) return;
      if (startYRef.current === null || startXRef.current === null) return;
      if (e.touches.length !== 1) return;

      const currentY = e.touches[0].clientY;
      const currentX = e.touches[0].clientX;
      const deltaY = currentY - startYRef.current;
      const deltaX = Math.abs(currentX - startXRef.current);

      // Ignore upward scrolls or mostly horizontal gestures
      if (deltaY <= 0 || getScrollTop() > 2) {
        if (pullingRef.current) {
          pullingRef.current = false;
          setPullDistance(0);
        }
        return;
      }

      if (!pullingRef.current && deltaX > deltaY) {
        startYRef.current = null;
        startXRef.current = null;
        return;
      }

      pullingRef.current = true;
      // Resistance curve so pulling feels natural and elastic
      const dampened = Math.min(maxPull, deltaY * 0.55);
      setPullDistance(dampened);
    },
    [disabled, isRefreshing, getScrollTop, maxPull],
  );

  const finishPull = useCallback(async () => {
    const reachedThreshold = pullDistance >= threshold;
    startYRef.current = null;
    startXRef.current = null;

    if (!pullingRef.current) {
      setPullDistance(0);
      return;
    }

    pullingRef.current = false;

    if (!reachedThreshold) {
      setPullDistance(0);
      return;
    }

    setIsRefreshing(true);
    setPullDistance(threshold * 0.75);

    try {
      await onRefresh();
    } finally {
      setIsRefreshing(false);
      setPullDistance(0);
    }
  }, [pullDistance, threshold, onRefresh]);

  useEffect(() => {
    return () => {
      pullingRef.current = false;
    };
  }, []);

  const readyToRelease = pullDistance >= threshold;
  const progress = Math.min(1, pullDistance / threshold);
  const showIndicator = pullDistance > 2 || isRefreshing;

  return (
    <div
      ref={containerRef}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={() => void finishPull()}
      onTouchCancel={() => void finishPull()}
      className={`relative ${className}`}
    >
      {/* Pull Indicator */}
      <div
        aria-hidden={!showIndicator}
        style={{
          height: showIndicator ? `${Math.max(pullDistance, isRefreshing ? 48 : 0)}px` : "0px",
          opacity: showIndicator ? 1 : 0,
        }}
        className="flex items-center justify-center overflow-hidden transition-[height,opacity] duration-150 ease-out"
      >
        <div className="flex items-center gap-2 rounded-full border border-border/80 bg-card px-3.5 py-1.5 text-xs font-medium text-muted-foreground shadow-sm">
          {isRefreshing ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
              <span>Refreshing...</span>
            </>
          ) : (
            <>
              <ArrowDown
                style={{
                  transform: `rotate(${readyToRelease ? 180 : progress * 140}deg)`,
                }}
                className={`h-3.5 w-3.5 transition-transform duration-150 ${
                  readyToRelease ? "text-primary" : "text-muted-foreground"
                }`}
              />
              <span>{readyToRelease ? "Release to refresh" : "Pull to refresh"}</span>
            </>
          )}
        </div>
      </div>

      {/* Content shifts slightly down while pulling */}
      <div
        style={{
          transform:
            !isRefreshing && pullDistance > 0
              ? `translateY(${Math.min(pullDistance * 0.25, 16)}px)`
              : "translateY(0px)",
        }}
        className="transition-transform duration-150 ease-out"
      >
        {children}
      </div>
    </div>
  );
}
