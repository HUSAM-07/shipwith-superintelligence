// The folder glyph and the page art of agentsUI's Files screens, with the file's own extension on
// the tag (theirs knew three kinds and printed DOC on everything else).
import "./files.css";

export function FolderGlyph({ size = 26 }: { size?: number }) {
  return (
    <svg className="aui-fs-folder-glyph" width={size} height={size} viewBox="0 0 26 26" fill="none" aria-hidden="true">
      <path d="M5 7a2.5 2.5 0 0 1 2.5-2.5h2.4c.8 0 1.5.4 2 1l.9 1.2h5.7A2.5 2.5 0 0 1 21 9.2V12H5V7z" />
      <path d="M3 12.6A2.6 2.6 0 0 1 5.6 10h14.8a2.6 2.6 0 0 1 2.6 2.6v.4c0 3-.5 5.3-1.2 6.9a2.6 2.6 0 0 1-2.4 1.6H6.6a2.6 2.6 0 0 1-2.4-1.6C3.5 18.3 3 16 3 13v-.4z" />
    </svg>
  );
}

/** Rows of the page art: each is a list of cell widths (flex ratios). */
const ART: Record<"pdf" | "sheet" | "doc", { image?: boolean; head?: boolean; rows: number[][] }> = {
  pdf: { image: true, rows: [[1], [1, 1], [1, 2]] },
  sheet: { head: true, rows: Array.from({ length: 5 }, () => [1, 1, 1]) },
  doc: { rows: [[1], [1, 1, 1], [2, 1], [1, 1, 1], [2, 1], [3, 1.4]] },
};

/** A small page with a coloured type tag: the preview of a file. */
export function DocArt({ kind, tag }: { kind: "pdf" | "sheet" | "doc"; tag: string }) {
  const art = ART[kind];
  return (
    <span className="aui-fs-art" data-kind={kind} aria-hidden="true">
      <span className="aui-fs-art__page">
        {art.image && <span className="aui-fs-art__image" />}
        <span className="aui-fs-art__rows">
          {art.rows.map((row, r) => (
            <span key={r} className="aui-fs-art__row" data-head={art.head && r === 0 ? "" : undefined}>
              {row.map((w, c) => (
                <i key={c} style={{ flexGrow: w }} data-gap={kind === "doc" && r === art.rows.length - 1 && c === 1 ? "" : undefined} />
              ))}
            </span>
          ))}
        </span>
      </span>
      <span className="aui-fs-art__tag">{tag}</span>
    </span>
  );
}
