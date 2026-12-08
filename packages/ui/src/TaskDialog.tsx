import { bindTaskDialogFocus } from "./taskDialogFocus";
import React, { useEffect, useId, useRef, useState } from "react";
import { hostContentSize, HOST_GEOMETRY_EVENT } from "./hostGeometry";
import { NARROW_CONTENT_WIDTH } from "./workspaceLayout";

export type TaskDialogProps = {
  title: string;
  children: React.ReactNode;
  descriptionId?: string;
  pending: boolean;
  cancelLabel?: string;
  role?: "dialog" | "alertdialog";
  onCancel(): void;
  onDismiss?(): void;
  originKey?: string;
  className?: string;
  backdropClassName?: string;
  headerBrand?: React.ReactNode;
  fullOnNarrow?: boolean;
  headerDismiss?: boolean;
  showCancel?: boolean;
  initialFocusKey?: string;
  returnLabel?: string;
  focusVersion?: number;
};

export function TaskDialog({
  title,
  children,
  descriptionId,
  pending,
  cancelLabel = "Cancel",
  role = "dialog",
  onCancel,
  onDismiss,
  originKey,
  className,
  backdropClassName,
  headerBrand,
  fullOnNarrow = true,
  headerDismiss = false,
  showCancel = true,
  initialFocusKey,
  returnLabel = "Close",
  focusVersion,
}: TaskDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const returnRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const [narrow, setNarrow] = useState(
    () =>
      typeof window !== "undefined" &&
      hostContentSize(window, document).width <= NARROW_CONTENT_WIDTH
  );
  useEffect(() => {
    const resize = () =>
      setNarrow(
        hostContentSize(window, document).width <= NARROW_CONTENT_WIDTH
      );
    window.addEventListener("resize", resize);
    window.addEventListener(HOST_GEOMETRY_EVENT, resize);
    resize();
    return () => {
      window.removeEventListener("resize", resize);
      window.removeEventListener(HOST_GEOMETRY_EVENT, resize);
    };
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    return bindTaskDialogFocus(dialog, {
      originKey,
      initialFocusKey,
      fallback: returnRef.current ?? cancelRef.current,
    });
  }, [originKey, initialFocusKey, focusVersion]);

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (onDismiss) onDismiss();
      else if (!pending) onCancel();
      return;
    }
  }

  return (
    <div
      className={`task-dialog-backdrop ${backdropClassName ?? ""} ${narrow && role === "dialog" && fullOnNarrow ? "task-dialog-full" : ""}`}
      role="presentation"
    >
      <div
        className={`task-dialog ${className ?? ""}`}
        data-task-dialog=""
        data-initial-focus={initialFocusKey}
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        tabIndex={-1}
        ref={dialogRef}
        onKeyDown={handleKeyDown}
      >
        <header className="task-dialog-header">
          {headerBrand}
          {onDismiss && (
            <button
              data-task-return=""
              ref={returnRef}
              type="button"
              aria-label={headerDismiss ? cancelLabel : undefined}
              className={headerDismiss ? "task-dialog-header-close" : undefined}
              onClick={onDismiss}
            >
              {headerDismiss ? "×" : returnLabel}
            </button>
          )}
          {!headerBrand && <h2 id={titleId}>{title}</h2>}
        </header>
        {headerBrand ? (
          <div className="task-dialog-body">
            <h2 id={titleId}>{title}</h2>
            {children}
          </div>
        ) : (
          children
        )}
        {showCancel && (
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            disabled={pending}
            className="text-button"
          >
            {cancelLabel}
          </button>
        )}
      </div>
    </div>
  );
}
