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
import { join } from "node:path";
import { detectPhp, detectRuby } from "../utils.mjs";

const makeTempDir = () => mkdtempSync(join(tmpdir(), "atom-common-"));

// A program that succeeds for any arguments, named like the real one.
const makeFakeProgram = (dirPath, name) => {
  const filePath = join(dirPath, name);
  writeFileSync(filePath, "#!/bin/sh\necho 'ruby 3.4.7'\nexit 0\n");
  chmodSync(filePath, 0o755);
  return filePath;
};

const withEnv = (vars, fn) => {
  const saved = {};
  for (const key of Object.keys(vars)) {
    saved[key] = process.env[key];
    if (vars[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = vars[key];
    }
  }
  try {
    return fn();
  } finally {
    for (const key of Object.keys(saved)) {
      if (saved[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = saved[key];
      }
    }
  }
};

test(
  "a program found only through the working directory is not run",
  { skip: process.platform === "win32" },
  () => {
    const dir = makeTempDir();
    const oldCwd = process.cwd();
    try {
      makeFakeProgram(dir, "fakephp");
      process.chdir(dir);
      // The empty PATH entry stands for the working directory, which holds
      // the program; the lookup skips it, so nothing is spawned.
      const found = withEnv(
        { PHP_CMD: "fakephp", PATH: ":/usr/bin:/bin" },
        () => detectPhp()
      );
      assert.equal(found, false);
    } finally {
      process.chdir(oldCwd);
      rmSync(dir, { recursive: true, force: true });
    }
  }
);

test(
  "an override that points into the excluded input is refused",
  { skip: process.platform === "win32" },
  () => {
    const dir = makeTempDir();
    try {
      const input = join(dir, "input");
      mkdirSync(join(input, "bin"), { recursive: true });
      const inside = makeFakeProgram(join(input, "bin"), "ruby");
      const outsideBin = join(dir, "tools");
      mkdirSync(outsideBin);
      const outside = makeFakeProgram(outsideBin, "ruby");
      withEnv({ RUBY_CMD: inside }, () => {
        assert.equal(detectRuby("3.4.x", { excludeRoot: input }), false);
        assert.equal(detectRuby("3.4.x"), true);
      });
      withEnv({ RUBY_CMD: outside }, () => {
        assert.equal(detectRuby("3.4.x", { excludeRoot: input }), true);
      });
      withEnv({ RUBY_CMD: undefined, PATH: join(input, "bin") }, () => {
        assert.equal(detectRuby(undefined, { excludeRoot: input }), false);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
);
