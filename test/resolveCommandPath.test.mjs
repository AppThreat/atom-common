import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  chmodSync,
  rmSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join, delimiter, sep } from "node:path";
import { resolveCommandPath } from "../utils.mjs";

const makeTempDir = () => mkdtempSync(join(tmpdir(), "atom-common-"));

// Creates a regular executable file and hands back its path.
const makeExecutable = (dirPath, name) => {
  const filePath = join(dirPath, name);
  writeFileSync(filePath, "#!/bin/sh\n");
  chmodSync(filePath, 0o755);
  return filePath;
};

test("only absolute PATH entries are searched", () => {
  const dir = makeTempDir();
  const oldCwd = process.cwd();
  try {
    const absBin = join(dir, "absbin");
    mkdirSync(absBin);
    makeExecutable(absBin, "fakeprog");
    const workDir = join(dir, "work");
    const relBin = join("relbin");
    mkdirSync(join(workDir, "relbin"), { recursive: true });
    makeExecutable(join(workDir, "relbin"), "fakeprog");
    process.chdir(workDir);
    // The relative entry holds the program too, but it is never searched.
    assert.equal(
      resolveCommandPath("fakeprog", {
        pathEnv: [relBin, absBin].join(delimiter)
      }),
      join(absBin, "fakeprog")
    );
    assert.equal(
      resolveCommandPath("fakeprog", { pathEnv: relBin }),
      null
    );
  } finally {
    process.chdir(oldCwd);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a PATH directory under an excluded root is skipped", () => {
  const dir = makeTempDir();
  try {
    const projectBin = join(dir, "project", "bin");
    mkdirSync(projectBin, { recursive: true });
    makeExecutable(projectBin, "fakeprog");
    const otherBin = join(dir, "other", "bin");
    mkdirSync(otherBin, { recursive: true });
    makeExecutable(otherBin, "fakeprog");
    const fakePath = [projectBin, otherBin].join(delimiter);
    assert.equal(
      resolveCommandPath("fakeprog", {
        pathEnv: fakePath,
        excludeRoot: join(dir, "project")
      }),
      join(otherBin, "fakeprog")
    );
    assert.equal(
      resolveCommandPath("fakeprog", {
        pathEnv: fakePath,
        excludeRoot: dir
      }),
      null
    );
    assert.equal(
      resolveCommandPath("fakeprog", {
        pathEnv: fakePath,
        excludeRoot: [join(dir, "other")]
      }),
      join(projectBin, "fakeprog")
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a PATH directory under the working directory is skipped", () => {
  const dir = makeTempDir();
  const oldCwd = process.cwd();
  try {
    const localBin = join(dir, "localbin");
    mkdirSync(localBin);
    makeExecutable(localBin, "fakeprog");
    process.chdir(dir);
    assert.equal(
      resolveCommandPath("fakeprog", { pathEnv: localBin }),
      null
    );
    process.chdir(oldCwd);
    assert.equal(
      resolveCommandPath("fakeprog", { pathEnv: localBin }),
      join(localBin, "fakeprog")
    );
  } finally {
    process.chdir(oldCwd);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PATHEXT extensions and the bare name are tried on win32", () => {
  const dir = makeTempDir();
  try {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "fakeprog.EXE"), "");
    assert.equal(
      resolveCommandPath("fakeprog", {
        platform: "win32",
        pathEnv: bin,
        pathExt: ".COM;.EXE;.BAT;.CMD"
      }),
      join(bin, "fakeprog.EXE")
    );
    // A file with no extension is found through the bare name.
    const plainBin = join(dir, "plainbin");
    mkdirSync(plainBin);
    writeFileSync(join(plainBin, "fakeprog"), "");
    assert.equal(
      resolveCommandPath("fakeprog", {
        platform: "win32",
        pathEnv: plainBin
      }),
      join(plainBin, "fakeprog")
    );
    assert.equal(
      resolveCommandPath("nosuchprog", { platform: "win32", pathEnv: bin }),
      null
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a bare command name resolves through the PATH lookup", () => {
  const dir = makeTempDir();
  try {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    const prog = makeExecutable(bin, "fakeprog");
    assert.equal(
      resolveCommandPath("fakeprog", { pathEnv: bin }),
      prog
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a missing command resolves to null", () => {
  const dir = makeTempDir();
  try {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    assert.equal(
      resolveCommandPath("no-such-command", { pathEnv: bin }),
      null
    );
    assert.equal(resolveCommandPath("", { pathEnv: bin }), null);
    assert.equal(resolveCommandPath("fakeprog", { pathEnv: "" }), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an explicit path is verified, not trusted", () => {
  const dir = makeTempDir();
  const oldCwd = process.cwd();
  try {
    const bin = join(dir, "project", "bin");
    mkdirSync(bin, { recursive: true });
    const prog = makeExecutable(bin, "fakeprog");
    assert.equal(resolveCommandPath(prog), prog);
    assert.equal(
      resolveCommandPath(prog, { excludeRoot: join(dir, "project") }),
      null
    );
    assert.equal(
      resolveCommandPath(prog, { excludeRoot: [join(dir, "elsewhere")] }),
      prog
    );
    assert.equal(
      resolveCommandPath(join(dir, "project", "bin", "missing")),
      null
    );
    // A path that names a directory is not a command.
    assert.equal(resolveCommandPath(bin), null);
    // A relative path is resolved against the working directory. After the
    // chdir, process.cwd() is the physical path, which is what resolve uses.
    process.chdir(dir);
    assert.equal(
      resolveCommandPath(`.${sep}project${sep}bin${sep}fakeprog`),
      join(process.cwd(), "project", "bin", "fakeprog")
    );
  } finally {
    process.chdir(oldCwd);
    rmSync(dir, { recursive: true, force: true });
  }
});
