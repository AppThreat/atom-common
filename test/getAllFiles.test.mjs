import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  symlinkSync,
  rmSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAllFiles } from "../utils.mjs";

const makeTempDir = () => mkdtempSync(join(tmpdir(), "atom-common-"));

const sorted = (files) => files.slice().sort();

test("normal discovery finds nested files and honours the ignore rules", () => {
  const dir = makeTempDir();
  try {
    mkdirSync(join(dir, "src", "deep"), { recursive: true });
    mkdirSync(join(dir, "node_modules", "pkg"), { recursive: true });
    mkdirSync(join(dir, "docs"), { recursive: true });
    mkdirSync(join(dir, ".hidden"), { recursive: true });
    writeFileSync(join(dir, "src", "a.js"), "");
    writeFileSync(join(dir, "src", "deep", "b.js"), "");
    writeFileSync(join(dir, "node_modules", "pkg", "c.js"), "");
    writeFileSync(join(dir, "docs", "d.js"), "");
    writeFileSync(join(dir, ".hidden", "e.js"), "");
    writeFileSync(join(dir, "three.js"), "");
    writeFileSync(join(dir, "readme.md"), "");
    const result = getAllFiles(dir, ".js");
    assert.deepEqual(sorted(result), sorted([
      join(dir, "src", "a.js"),
      join(dir, "src", "deep", "b.js")
    ]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a linked directory outside the input is not descended", { skip: process.platform === "win32" }, () => {
  const dir = makeTempDir();
  try {
    mkdirSync(join(dir, "input", "src"), { recursive: true });
    mkdirSync(join(dir, "outside"), { recursive: true });
    writeFileSync(join(dir, "input", "src", "a.js"), "");
    writeFileSync(join(dir, "outside", "secret.js"), "");
    symlinkSync(join(dir, "outside"), join(dir, "input", "linked"));
    const result = getAllFiles(join(dir, "input"), ".js");
    assert.deepEqual(sorted(result), [join(dir, "input", "src", "a.js")]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a linked file outside the input is not returned", { skip: process.platform === "win32" }, () => {
  const dir = makeTempDir();
  try {
    mkdirSync(join(dir, "input"), { recursive: true });
    mkdirSync(join(dir, "outside"), { recursive: true });
    writeFileSync(join(dir, "input", "a.js"), "");
    writeFileSync(join(dir, "outside", "secret.js"), "");
    symlinkSync(join(dir, "outside", "secret.js"), join(dir, "input", "leak.js"));
    const result = getAllFiles(join(dir, "input"), ".js");
    assert.deepEqual(sorted(result), [join(dir, "input", "a.js")]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a link that stays inside the input is returned", { skip: process.platform === "win32" }, () => {
  const dir = makeTempDir();
  try {
    mkdirSync(join(dir, "input", "src"), { recursive: true });
    writeFileSync(join(dir, "input", "src", "a.js"), "");
    symlinkSync(join(dir, "input", "src", "a.js"), join(dir, "input", "alias.js"));
    const result = getAllFiles(join(dir, "input"), ".js");
    assert.deepEqual(sorted(result), sorted([
      join(dir, "input", "src", "a.js"),
      join(dir, "input", "alias.js")
    ]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a linked directory inside the input is still descended", { skip: process.platform === "win32" }, () => {
  const dir = makeTempDir();
  try {
    mkdirSync(join(dir, "input", "real"), { recursive: true });
    writeFileSync(join(dir, "input", "real", "b.js"), "");
    symlinkSync(join(dir, "input", "real"), join(dir, "input", "linkeddir"));
    const result = getAllFiles(join(dir, "input"), ".js");
    assert.deepEqual(sorted(result), sorted([
      join(dir, "input", "real", "b.js"),
      join(dir, "input", "linkeddir", "b.js")
    ]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a link cycle terminates and real files are returned once each", { skip: process.platform === "win32" }, () => {
  const dir = makeTempDir();
  try {
    mkdirSync(join(dir, "input", "nested"), { recursive: true });
    writeFileSync(join(dir, "input", "a.js"), "");
    writeFileSync(join(dir, "input", "nested", "b.js"), "");
    symlinkSync(".", join(dir, "input", "loop"));
    symlinkSync("..", join(dir, "input", "nested", "up"));
    const result = getAllFiles(join(dir, "input"), ".js");
    assert.deepEqual(sorted(result), sorted([
      join(dir, "input", "a.js"),
      join(dir, "input", "nested", "b.js")
    ]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a dangling link does not throw and does not appear", { skip: process.platform === "win32" }, () => {
  const dir = makeTempDir();
  try {
    mkdirSync(join(dir, "input"), { recursive: true });
    writeFileSync(join(dir, "input", "a.js"), "");
    symlinkSync("missing.js", join(dir, "input", "dangling.js"));
    symlinkSync("missingdir", join(dir, "input", "danglingdir"));
    const result = getAllFiles(join(dir, "input"), ".js");
    assert.deepEqual(sorted(result), [join(dir, "input", "a.js")]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the input root given as a symlink still works", { skip: process.platform === "win32" }, () => {
  const dir = makeTempDir();
  try {
    mkdirSync(join(dir, "real", "nested"), { recursive: true });
    writeFileSync(join(dir, "real", "a.js"), "");
    writeFileSync(join(dir, "real", "nested", "b.js"), "");
    symlinkSync(join(dir, "real"), join(dir, "root-link"));
    const result = getAllFiles(join(dir, "root-link"), ".js");
    assert.deepEqual(sorted(result), sorted([
      join(dir, "root-link", "a.js"),
      join(dir, "root-link", "nested", "b.js")
    ]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
