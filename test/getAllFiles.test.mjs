import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  symlinkSync,
  chmodSync,
  rmSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAllFiles, isPathInside } from "../utils.mjs";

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
    assert.deepEqual(
      sorted(result),
      sorted([join(dir, "src", "a.js"), join(dir, "src", "deep", "b.js")])
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  "a linked directory outside the input is not descended",
  { skip: process.platform === "win32" },
  () => {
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
  }
);

test(
  "a linked file outside the input is not returned",
  { skip: process.platform === "win32" },
  () => {
    const dir = makeTempDir();
    try {
      mkdirSync(join(dir, "input"), { recursive: true });
      mkdirSync(join(dir, "outside"), { recursive: true });
      writeFileSync(join(dir, "input", "a.js"), "");
      writeFileSync(join(dir, "outside", "secret.js"), "");
      symlinkSync(
        join(dir, "outside", "secret.js"),
        join(dir, "input", "leak.js")
      );
      const result = getAllFiles(join(dir, "input"), ".js");
      assert.deepEqual(sorted(result), [join(dir, "input", "a.js")]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
);

test(
  "a link that stays inside the input is returned",
  { skip: process.platform === "win32" },
  () => {
    const dir = makeTempDir();
    try {
      mkdirSync(join(dir, "input", "src"), { recursive: true });
      writeFileSync(join(dir, "input", "src", "a.js"), "");
      symlinkSync(
        join(dir, "input", "src", "a.js"),
        join(dir, "input", "alias.js")
      );
      const result = getAllFiles(join(dir, "input"), ".js");
      assert.deepEqual(
        sorted(result),
        sorted([
          join(dir, "input", "src", "a.js"),
          join(dir, "input", "alias.js")
        ])
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
);

test(
  "a linked directory inside the input is walked once, under its plain path",
  { skip: process.platform === "win32" },
  () => {
    const dir = makeTempDir();
    try {
      mkdirSync(join(dir, "input", "real"), { recursive: true });
      writeFileSync(join(dir, "input", "real", "b.js"), "");
      symlinkSync(join(dir, "input", "real"), join(dir, "input", "linkeddir"));
      const result = getAllFiles(join(dir, "input"), ".js");
      // The directory is walked once, under its plain spelling.
      assert.deepEqual(sorted(result), [join(dir, "input", "real", "b.js")]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
);

test(
  "a link cycle terminates and real files are returned once each",
  { skip: process.platform === "win32" },
  () => {
    const dir = makeTempDir();
    try {
      mkdirSync(join(dir, "input", "nested"), { recursive: true });
      writeFileSync(join(dir, "input", "a.js"), "");
      writeFileSync(join(dir, "input", "nested", "b.js"), "");
      symlinkSync(".", join(dir, "input", "loop"));
      symlinkSync("..", join(dir, "input", "nested", "up"));
      const result = getAllFiles(join(dir, "input"), ".js");
      assert.deepEqual(
        sorted(result),
        sorted([
          join(dir, "input", "a.js"),
          join(dir, "input", "nested", "b.js")
        ])
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
);

test(
  "a dangling link does not throw and does not appear",
  { skip: process.platform === "win32" },
  () => {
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
  }
);

test(
  "the input root given as a symlink still works",
  { skip: process.platform === "win32" },
  () => {
    const dir = makeTempDir();
    try {
      mkdirSync(join(dir, "real", "nested"), { recursive: true });
      writeFileSync(join(dir, "real", "a.js"), "");
      writeFileSync(join(dir, "real", "nested", "b.js"), "");
      symlinkSync(join(dir, "real"), join(dir, "root-link"));
      const result = getAllFiles(join(dir, "root-link"), ".js");
      assert.deepEqual(
        sorted(result),
        sorted([
          join(dir, "root-link", "a.js"),
          join(dir, "root-link", "nested", "b.js")
        ])
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
);

test(
  "a directory is listed under its plain path when links to it sort first",
  { skip: process.platform === "win32" },
  () => {
    const dir = makeTempDir();
    try {
      mkdirSync(join(dir, "input", "lib"), { recursive: true });
      mkdirSync(join(dir, "input", "pkg"), { recursive: true });
      writeFileSync(join(dir, "input", "lib", "x.js"), "");
      // "alias" sorts before "lib", and the plain spelling still wins.
      symlinkSync("lib", join(dir, "input", "alias"));
      // Links deeper in the tree that lead to the same directory add nothing.
      symlinkSync("../lib", join(dir, "input", "pkg", "b"));
      symlinkSync("../lib", join(dir, "input", "pkg", "a"));
      const result = getAllFiles(join(dir, "input"), ".js");
      assert.deepEqual(result, [join(dir, "input", "lib", "x.js")]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
);

test(
  "repeated links to the same directories are walked once",
  { skip: process.platform === "win32" },
  () => {
    const dir = makeTempDir();
    try {
      const input = join(dir, "input");
      const depth = 24;
      for (let i = 0; i <= depth; i++) {
        mkdirSync(join(input, `d${i}`), { recursive: true });
      }
      for (let i = 0; i < depth; i++) {
        symlinkSync(`../d${i + 1}`, join(input, `d${i}`, "a"));
        symlinkSync(`../d${i + 1}`, join(input, `d${i}`, "b"));
      }
      writeFileSync(join(input, `d${depth}`, "f.js"), "");
      const result = getAllFiles(input, ".js");
      assert.deepEqual(result, [join(input, `d${depth}`, "f.js")]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
);

test(
  "a link into an ignored directory is not followed",
  { skip: process.platform === "win32" },
  () => {
    const dir = makeTempDir();
    try {
      const input = join(dir, "input");
      mkdirSync(join(input, "node_modules", "pkg"), { recursive: true });
      mkdirSync(join(input, ".git", "hooks"), { recursive: true });
      mkdirSync(join(input, "docs"), { recursive: true });
      mkdirSync(join(input, "src"), { recursive: true });
      writeFileSync(join(input, "node_modules", "pkg", "index.js"), "");
      writeFileSync(join(input, ".git", "hooks", "hook.js"), "");
      writeFileSync(join(input, "docs", "guide.js"), "");
      writeFileSync(join(input, "src", "a.js"), "");
      symlinkSync("node_modules", join(input, "vendorjs"));
      symlinkSync(".git", join(input, "gitview"));
      symlinkSync("docs", join(input, "manual"));
      symlinkSync("node_modules/pkg/index.js", join(input, "entry.js"));
      const result = getAllFiles(input, ".js");
      assert.deepEqual(result, [join(input, "src", "a.js")]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
);

test("an input that cannot be resolved or read throws", () => {
  const dir = makeTempDir();
  try {
    assert.throws(() => getAllFiles(join(dir, "missing"), ".js"));
    writeFileSync(join(dir, "file.js"), "");
    assert.throws(() => getAllFiles(join(dir, "file.js"), ".js"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  "an unreadable input throws, an unreadable subdirectory is skipped",
  {
    skip: process.platform === "win32" || process.getuid?.() === 0
  },
  () => {
    const dir = makeTempDir();
    try {
      const input = join(dir, "input");
      mkdirSync(join(input, "locked"), { recursive: true });
      writeFileSync(join(input, "a.js"), "");
      writeFileSync(join(input, "locked", "b.js"), "");
      chmodSync(join(input, "locked"), 0o000);
      assert.deepEqual(getAllFiles(input, ".js"), [join(input, "a.js")]);
      chmodSync(join(input, "locked"), 0o755);
      chmodSync(input, 0o000);
      assert.throws(() => getAllFiles(input, ".js"));
    } finally {
      chmodSync(join(dir, "input"), 0o755);
      chmodSync(join(dir, "input", "locked"), 0o755);
      rmSync(dir, { recursive: true, force: true });
    }
  }
);

test("containment is decided segment by segment", () => {
  assert.equal(isPathInside("/a/bc", "/a/b", "linux"), false);
  assert.equal(isPathInside("/a/b/c", "/a/b", "linux"), true);
  assert.equal(isPathInside("/a/b", "/a/b", "linux"), true);
  assert.equal(isPathInside("/etc/passwd", "/", "linux"), true);
  assert.equal(isPathInside("/A/B/c", "/a/b", "linux"), false);
  assert.equal(isPathInside("C:\\Repo\\src\\x.js", "c:\\repo", "win32"), true);
  assert.equal(isPathInside("C:\\RepoX\\x.js", "c:\\repo", "win32"), false);
  assert.equal(isPathInside("D:\\tools\\php.exe", "C:\\", "win32"), false);
  assert.equal(isPathInside("c:\\tools\\php.exe", "C:\\", "win32"), true);
  assert.equal(isPathInside("C:/repo/src", "C:\\repo", "win32"), true);
});
