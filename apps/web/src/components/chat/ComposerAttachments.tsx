// Attachments in the chat: the composer's strip of 56px tiles while files upload, and what a sent
// message shows. Our own build of the behaviour BoardUI's Composer Attachments describes (a Pro
// component, so nothing is copied): an image fills its tile, any other file shows its type icon
// and name; a ring draws clockwise round the tile as it uploads, with the percentage in the
// corner, and once it lands the percentage gives way to the remove button. File types reuse
// Kobra's Attachment kinds and tints, so a file looks the same everywhere in the app.
import type { Attachment } from "@shipwith/core";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Download, RotateCcw, X } from "@/components/icons";
import { fileKind, KIND_ICON, KIND_TINT } from "../kobra/attachment";
import { formatBytes } from "../kobra/_shared";
import { morphSpring } from "../../lib/motion";

/** A file on its way into a message. `attachment` is set once it has uploaded. */
export interface PendingAttachment {
  key: string;
  name: string;
  /** A blob: URL for images, so the tile shows the picture before it lands. */
  preview?: string;
  /** 0–100 while uploading. */
  progress: number;
  attachment?: Attachment;
  error?: string;
}

export function AttachmentStrip({ items, onRemove, onRetry }: { items: PendingAttachment[]; onRemove: (key: string) => void; onRetry: (key: string) => void }) {
  return (
    // Padding inside the scroller leaves room for the ring and the corner badge, which sit outside each tile.
    <div className="flex gap-3 overflow-x-auto overflow-y-hidden px-3 pt-3 pb-2" role="list" aria-label="Attachments">
      <AnimatePresence initial={false}>
        {items.map((p) => (
          <AttachmentTile key={p.key} item={p} onRemove={() => onRemove(p.key)} onRetry={() => onRetry(p.key)} />
        ))}
      </AnimatePresence>
    </div>
  );
}

function AttachmentTile({ item, onRemove, onRetry }: { item: PendingAttachment; onRemove: () => void; onRetry: () => void }) {
  const reduced = useReducedMotion();
  const kind = fileKind(item.name);
  const Icon = KIND_ICON[kind];
  const landed = !!item.attachment;
  const blur = reduced ? {} : { filter: "blur(3px)" };
  return (
    <motion.div
      role="listitem"
      layout
      initial={reduced ? false : { opacity: 0, scale: 0.8 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.8 }}
      transition={morphSpring}
      className="relative size-14 shrink-0"
      title={item.error ?? item.name}
    >
      <div className={`flex size-14 flex-col items-center justify-center overflow-hidden rounded-xl ${item.error ? "bg-destructive-subtle text-destructive" : item.preview ? "bg-muted" : KIND_TINT[kind]}`}>
        {item.preview ? (
          <img src={item.preview} alt={item.name} className={`size-full object-cover transition-opacity ${landed ? "" : "opacity-60"}`} />
        ) : (
          <>
            <Icon size={22} weight="fill" />
            <span className="mt-0.5 w-full truncate px-1 text-center text-[9.5px] leading-tight text-foreground-2">{item.name}</span>
          </>
        )}
      </div>
      {item.error && (
        <button type="button" onClick={onRetry} aria-label={`Upload ${item.name} again`} className="absolute inset-0 flex items-center justify-center rounded-xl bg-destructive-subtle/80 text-destructive">
          <RotateCcw size={18} />
        </button>
      )}
      {/* The upload ring: a rounded square traced clockwise from the top. */}
      {!landed && !item.error && (
        <svg className="pointer-events-none absolute -inset-[3px] size-[62px] overflow-visible text-brand" viewBox="0 0 62 62" aria-hidden>
          <rect x="1.5" y="1.5" width="59" height="59" rx="14" fill="none" stroke="currentColor" strokeOpacity="0.15" strokeWidth="2" />
          <rect x="1.5" y="1.5" width="59" height="59" rx="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" pathLength={100} strokeDasharray={`${item.progress} 100`} className="transition-[stroke-dasharray] duration-200" />
        </svg>
      )}
      <AnimatePresence initial={false} mode="popLayout">
        {landed || item.error ? (
          <motion.button
            key="remove"
            type="button"
            initial={{ opacity: 0, ...blur }}
            animate={{ opacity: 1, filter: "blur(0px)" }}
            exit={{ opacity: 0 }}
            onClick={onRemove}
            aria-label={`Remove ${item.name}`}
            className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full bg-foreground text-background shadow-card"
          >
            <X size={11} weight="bold" />
          </motion.button>
        ) : (
          <motion.span
            key="progress"
            initial={false}
            exit={{ opacity: 0, ...blur }}
            className="absolute -top-1.5 -right-1.5 rounded-full bg-background px-1 text-[9.5px] font-medium tabular-nums text-foreground shadow-card ring-1 ring-border"
            aria-label={`Uploading ${item.name}, ${item.progress}%`}
          >
            {item.progress}%
          </motion.span>
        )}
      </AnimatePresence>
    </motion.div>
  );
}

/** What a sent message carries: images as a grid (each opens full size), other files as chips that download. */
export function SentAttachments({ attachments }: { attachments: Attachment[] }) {
  const images = attachments.filter((a) => a.kind === "image");
  const files = attachments.filter((a) => a.kind !== "image");
  return (
    <div className="mb-1 flex flex-col items-end gap-1.5">
      {images.length > 0 && (
        <div className={`grid w-full gap-1.5 ${images.length > 1 ? "grid-cols-2" : ""}`}>
          {images.map((a) => (
            <a key={a.id} href={a.url} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-2xl bg-muted shadow-card">
              <img src={a.url} alt={a.name} loading="lazy" width={a.width} height={a.height} className="max-h-[280px] w-full object-cover" />
            </a>
          ))}
        </div>
      )}
      {files.map((a) => {
        const kind = fileKind(a.name);
        const Icon = KIND_ICON[kind];
        return (
          <a key={a.id} href={a.url} download={a.name} className="group flex max-w-[280px] items-center gap-2.5 rounded-2xl bg-card p-2 pr-3 ring-1 ring-border transition-colors hover:bg-muted">
            <span className={`flex size-9 shrink-0 items-center justify-center rounded-lg ${KIND_TINT[kind]}`}>
              <Icon size={18} weight="fill" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium">{a.name}</span>
              <span className="block text-[11.5px] text-muted-foreground">{formatBytes(a.size)}</span>
            </span>
            <Download size={14} className="shrink-0 text-tertiary group-hover:text-foreground" />
          </a>
        );
      })}
    </div>
  );
}
