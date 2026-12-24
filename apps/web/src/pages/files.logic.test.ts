import type { StoredFile } from "@shipwith/core";
import { expect, it } from "vitest";
import { project } from "../../test/fixtures";
import { arrange, artOf, filesIn, foldersOf, LOOSE } from "./files.logic";

const file = (id: string, over: Partial<StoredFile> = {}): StoredFile => ({ id, name: `${id}.pdf`, url: `/files/${id}`, mime: "application/pdf", size: 10, kind: "file", projectId: null, botId: null, createdAt: 1, ...over }) as StoredFile;
const projects = [project("p1", "Launch"), project("p2", "Empty")];
const files = [file("a", { projectId: "p1", createdAt: 5 }), file("b", { projectId: "gone" }), file("c10", { createdAt: 9 }), file("c2", { createdAt: 3 })];

it("has a folder per project, and one for loose files only while there are any", () => {
  expect(foldersOf(files, projects)).toEqual([
    { id: "p1", name: "Launch", count: 1, updatedAt: 5 },
    { id: "p2", name: "Empty", count: 0, updatedAt: null },
    { id: LOOSE, name: "Not in a project", count: 3, updatedAt: 9 },
  ]);
  expect(foldersOf([files[0]], projects).map((f) => f.id)).toEqual(["p1", "p2"]);
});

it("shows a file whose project is gone among the loose ones", () => {
  expect(filesIn(files, LOOSE, projects).map((f) => f.id)).toEqual(["b", "c10", "c2"]);
});

it("finds and orders", () => {
  expect(arrange(files, "", "newest").map((f) => f.id)).toEqual(["c10", "a", "c2", "b"]);
  expect(arrange(files, "C", "name").map((f) => f.id)).toEqual(["c2", "c10"]);
});

it("draws a file by its type and tags it with its own extension", () => {
  expect(artOf({ name: "q.csv", mime: "text/csv" })).toEqual({ kind: "sheet", tag: "CSV" });
  expect(artOf({ name: "clip.mp4", mime: "video/mp4" })).toEqual({ kind: "doc", tag: "MP4" });
  expect(artOf({ name: "LICENSE", mime: "text/plain" })).toEqual({ kind: "doc", tag: "FILE" });
});
