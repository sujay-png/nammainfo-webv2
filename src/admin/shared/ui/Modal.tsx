import React, { useEffect } from "react";
import { lockScroll, unlockScroll } from "@/lib/scroll-lock";
import { X } from "lucide-react";
import clsx from "clsx";

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  description?: string;
  children: React.ReactNode;
  maxWidth?: "sm" | "md" | "lg" | "xl" | "2xl" | "3xl";
  /** "sheet" renders as a bottom sheet below md, and as the normal dialog from md up. */
  variant?: "dialog" | "sheet";
}

const maxWidthMap = {
  sm: "max-w-sm",
  md: "max-w-md",
  lg: "max-w-lg",
  xl: "max-w-xl",
  "2xl": "max-w-2xl",
  "3xl": "max-w-3xl",
};

export const Modal: React.FC<ModalProps> = ({
  isOpen,
  onClose,
  title,
  description,
  children,
  maxWidth = "lg",
  variant = "dialog",
}) => {
  const isSheet = variant === "sheet";
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    if (!isOpen) return;
    lockScroll();
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      unlockScroll();
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className={clsx(
        "fixed inset-0 z-50 flex justify-center overflow-hidden",
        isSheet ? "items-end md:items-center p-0 md:p-6" : "items-center p-3 sm:p-6"
      )}
    >
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-sm transition-opacity"
        onClick={onClose}
      />

      {/* Modal Dialog Content */}
      <div
        className={clsx(
          "relative w-full border-[var(--border)] shadow-2xl transition-all duration-200 z-10 overflow-y-auto overflow-x-hidden modal-scroll",
          isSheet
            ? "sheet-up md:animate-none rounded-t-[5px] md:rounded-[5px] border-t md:border bg-[var(--background)] md:bg-[var(--card)] max-h-[92dvh] md:max-h-[85vh] px-4 pt-2 pb-[calc(env(safe-area-inset-bottom)+20px)] md:p-6"
            : "rounded-[5px] border bg-[var(--card)] p-5 sm:p-6 max-h-[85vh]",
          maxWidthMap[maxWidth]
        )}
      >
        {isSheet && (
          <div className="md:hidden mx-auto mb-2 h-1 w-10 rounded-[2px] bg-[var(--border)]" aria-hidden />
        )}
        {(!isSheet || title || description) && (
        <div className="flex items-start justify-between pb-4 border-b border-[var(--border)]">
          <div>
            {title && (
              <h3 className="font-headline text-lg font-bold text-[var(--foreground)]">
                {title}
              </h3>
            )}
            {description && (
              <p className="mt-1 text-xs text-[var(--muted-foreground)]">
                {description}
              </p>
            )}
          </div>
          <button
            onClick={onClose}
            className="rounded-[5px] p-1.5 text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)] transition-colors"
          >
            <X size={18} />
          </button>
        </div>
        )}

        <div className={isSheet && !title && !description ? "" : "pt-4"}>{children}</div>
      </div>
    </div>
  );
};
