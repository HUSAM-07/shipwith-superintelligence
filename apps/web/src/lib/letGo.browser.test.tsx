// Whether the Mac app may let its closed window go: yes when everything on the page is kept
// elsewhere, no as soon as something would be lost.
import { afterEach, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { canLetGo } from "./letGo";
import { getDraft, saveOutbox, unfinished, updateDraft } from "./unsent";

const file = (landed: boolean) => ({ key: "f", name: "a.txt", progress: landed ? 100 : 40, ...(landed && { attachment: { id: "f", name: "a.txt", kind: "file", url: "/f/a" } }) }) as ReturnType<typeof getDraft>["files"][number];

afterEach(() => {
  updateDraft("b", () => ({ text: "", goal: null, files: [] }));
  saveOutbox({});
});

it("lets a page go with a draft in the composer, a search box left empty and switches set", async () => {
  await render(
    <>
      <textarea data-composer defaultValue="half a thought" />
      <input type="search" />
      <input type="checkbox" value="on" defaultChecked />
    </>,
  );
  expect(canLetGo()).toBe(true);
});

it.each([
  ["a form with something typed", <input key="x" defaultValue="Weekly report" />],
  ["an editor with text", <div key="x" contentEditable suppressContentEditableWarning>notes</div>],
  ["an open dialog", <div key="x" role="dialog" />],
  ["an open terminal", <div key="x" data-terminal />],
])("keeps %s", async (_, ui) => {
  await render(ui);
  expect(canLetGo()).toBe(false);
});

it("keeps a page that's uploading or sending, and not one whose file has landed or message failed", () => {
  updateDraft("b", () => ({ files: [file(false)] }));
  expect(unfinished()).toBe(true);
  updateDraft("b", () => ({ files: [file(true)] }));
  expect(canLetGo()).toBe(true);
  const item = { id: "m", text: "hi", attachments: [], createdAt: 1 };
  saveOutbox({ b: [{ ...item, status: "sending" }] });
  expect(canLetGo()).toBe(false);
  saveOutbox({ b: [{ ...item, status: "failed" }] });
  expect(canLetGo()).toBe(true);
});
