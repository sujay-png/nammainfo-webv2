"use client";

import { telHref } from "@/lib/phone";
import Image from "next/image";
import { MessageCircle, Phone, X } from "lucide-react";

export interface ServicePopupItem {
  name: string;
  description?: string;
  price?: string;
  emoji?: string;
  category?: string;
  image_url?: string;
}

/**
 * Bottom-sheet / modal showing details and enquiry CTA for a service or product.
 */
export default function ServiceDetailModal({
  item,
  themeVars,
  whatsAppNumber,
  phone,
  onClose,
}: {
  item: ServicePopupItem;
  themeVars: Record<string, string>;
  whatsAppNumber: string | null;
  phone: string | null | undefined;
  onClose: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-[70] flex items-end justify-center bg-black/60 sm:items-center"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-t-3xl bg-[var(--card)] p-5 pb-8 shadow-xl sm:rounded-3xl sm:pb-5"
        style={themeVars as React.CSSProperties}
        onClick={(e) => e.stopPropagation()}
      >
        {item.image_url && (
          <div className="relative mb-4 aspect-[4/3] w-full overflow-hidden rounded-2xl bg-[var(--accent)]">
            <Image
              src={item.image_url}
              alt={item.name}
              fill
              sizes="(max-width: 512px) 100vw, 512px"
              className="object-cover"
            />
          </div>
        )}
        <div className="mb-4 flex items-start justify-between">
          <div className="flex items-center gap-3">
            {!item.image_url && (
              <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[var(--accent)] text-2xl">
                {item.emoji || "⚡"}
              </div>
            )}
            <div>
              <h3 className="font-headline text-lg font-bold text-[var(--foreground)]">
                {item.name}
              </h3>
              {item.category && (
                <p className="text-[10px] font-medium uppercase tracking-wider text-[var(--muted-foreground)]">
                  {item.category}
                </p>
              )}
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-full p-1.5 text-[var(--muted-foreground)] hover:bg-[var(--accent)]"
          >
            <X size={18} />
          </button>
        </div>

        {item.description && (
          <p className="mb-3 text-sm leading-relaxed text-[var(--muted-foreground)]">
            {item.description}
          </p>
        )}

        {item.price && (
          <div className="mb-4 inline-block rounded-lg bg-[var(--accent)] px-3 py-1.5">
            <span className="font-mono text-sm font-semibold text-[var(--foreground)]">
              {item.price}
            </span>
          </div>
        )}

        {whatsAppNumber ? (
          <a
            href={`https://wa.me/${whatsAppNumber}?text=${encodeURIComponent(
              `Hi, I'm interested in your service: ${item.name}. Could you please share more details?`
            )}`}
            target="_blank"
            rel="noopener noreferrer"
            className="flex w-full items-center justify-center gap-2 rounded-2xl bg-[var(--foreground)] py-3.5 text-sm font-semibold text-[var(--background)] transition hover:opacity-90"
          >
            <MessageCircle size={18} />
            Enquire on WhatsApp
          </a>
        ) : phone ? (
          <a
            href={telHref(phone)}
            className="flex w-full items-center justify-center gap-2 rounded-2xl bg-[var(--foreground)] py-3.5 text-sm font-semibold text-[var(--background)] transition hover:opacity-90"
          >
            <Phone size={18} />
            Call to Enquire
          </a>
        ) : null}
      </div>
    </div>
  );
}
