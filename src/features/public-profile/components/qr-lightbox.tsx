"use client";

import Image from "next/image";
import { X } from "lucide-react";

/**
 * Full-screen lightbox showing a bank account payment QR code.
 */
export default function QrLightbox({
  src,
  onClose,
}: {
  src: string;
  onClose: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/90 p-4"
      onClick={onClose}
    >
      <button
        onClick={onClose}
        className="absolute right-4 top-4 rounded-full bg-white/10 p-2 text-white backdrop-blur transition hover:bg-white/20"
      >
        <X size={20} />
      </button>
      <div
        className="rounded-2xl bg-[#fff] p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <Image
          src={src}
          alt="Payment QR Code"
          width={320}
          height={320}
          className="h-72 w-72 object-contain sm:h-80 sm:w-80"
        />
        <p className="mt-2 text-center text-xs text-gray-500">Scan to pay</p>
      </div>
    </div>
  );
}
