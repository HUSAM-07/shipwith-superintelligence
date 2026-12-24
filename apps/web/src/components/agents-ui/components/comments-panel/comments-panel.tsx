"use client";
// agentsUI Comments Panel. Ours keeps its card, rows and look, and drops what line notes on a diff
// don't have: the Questions and Edits tabs, /edit commands, sorting, resolving and its own field
// (a note is written on its line). Added: `where` a comment points, and taking one back.
import { forwardRef, type CSSProperties, type HTMLAttributes, type ReactNode } from "react";
import { IconX } from "../../lib/icons";
import { cn } from "../../lib/utils";
import "./comments-panel.css";

export type PanelComment = {
  id: string;
  /** What it's about, e.g. "src/app.ts:12" */
  where: string;
  text: string;
};

export interface CommentsPanelProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  comments: PanelComment[];
  onRemove?: (id: string) => void;
  title?: string;
  /** Under the card, e.g. the field that sends them */
  children?: ReactNode;
}

export const CommentsPanel = forwardRef<HTMLElement, CommentsPanelProps>(function CommentsPanel({ comments, onRemove, title = "Comments", children, className, ...rest }, ref) {
  return (
    <section ref={ref} className={cn("aui-root aui-cp", className)} aria-label={title} {...rest}>
      <header className="aui-cp__head">
        <h3 className="aui-cp__title">{title}</h3>
        <span className="aui-cp__time aui-tnum">{comments.length}</span>
      </header>
      <div className="aui-cp__card">
        <ul className="aui-cp__list" aria-label={title}>
          {comments.map((c, i) => (
            <li key={c.id} className="aui-cp__item" style={{ "--_i": i } as CSSProperties}>
              <div className="aui-cp__meta">
                <span className="aui-cp__where" title={c.where}>
                  {c.where}
                </span>
                {onRemove && (
                  <button type="button" className="aui-cp__resolve" aria-label="Remove comment" title="Remove" onClick={() => onRemove(c.id)}>
                    <IconX size={14} />
                  </button>
                )}
              </div>
              <p className="aui-cp__text">{c.text}</p>
            </li>
          ))}
        </ul>
      </div>
      {children}
    </section>
  );
});
CommentsPanel.displayName = "CommentsPanel";
