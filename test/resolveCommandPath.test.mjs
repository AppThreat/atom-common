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
import { resolveCommandPath, searchPathEntries } from "../utils.mjs";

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
    assert.equal(resolveCommandPath("fakeprog", { pathEnv: relBin }), null);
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

test("an absolute PATH directory under the working directory is searched", () => {
  const dir = makeTempDir();
  const oldCwd = process.cwd();
  try {
    const localBin = join(dir, "localbin");
    mkdirSync(localBin);
    makeExecutable(localBin, "fakeprog");
    // A run started from a home directory still finds the tools installed
    // under it; only the scanned input is excluded.
    process.chdir(dir);
    assert.equal(
      resolveCommandPath("fakeprog", { pathEnv: localBin }),
      join(localBin, "fakeprog")
    );
    assert.equal(
      resolveCommandPath("fakeprog", { pathEnv: localBin, excludeRoot: dir }),
      null
    );
  } finally {
    process.chdir(oldCwd);
    rmSync(dir, { recursive: true, force: true });
  }
});

// A file system of win32 paths held in memory, so the win32 rules run with
// win32 path semantics on every platform.
const fakeWindowsFileSystem = (files) => {
  const byKey = new Map(files.map((f) => [f.toLowerCase(), f]));
  const missing = (p) => {
    const error = new Error(`ENOENT: ${p}`);
    error.code = "ENOENT";
    return error;
  };
  return {
    statSync: (p) => {
      if (!byKey.has(p.toLowerCase())) {
        throw missing(p);
      }
      return { isFile: () => true };
    },
    accessSync: () => {},
    realpathSync: (p) => {
      const found = byKey.get(p.toLowerCase());
      if (found) {
        return found;
      }
      throw missing(p);
    }
  };
};

test("PATHEXT extensions and the bare name are tried on win32", () => {
  const fileSystem = fakeWindowsFileSystem([
    "C:\\tools\\bin\\fakeprog.EXE",
    "C:\\plain\\fakeprog"
  ]);
  const options = {
    platform: "win32",
    pathExt: ".COM;.EXE;.BAT;.CMD",
    fileSystem
  };
  assert.equal(
    resolveCommandPath("fakeprog", { ...options, pathEnv: "C:\\tools\\bin" }),
    "C:\\tools\\bin\\fakeprog.EXE"
  );
  // A file with no extension is found through the bare name.
  assert.equal(
    resolveCommandPath("fakeprog", { ...options, pathEnv: "C:\\plain" }),
    "C:\\plain\\fakeprog"
  );
  assert.equal(
    resolveCommandPath("nosuchprog", { ...options, pathEnv: "C:\\tools\\bin" }),
    null
  );
});

test("a name that carries an extension is tried as given first on win32", () => {
  const fileSystem = fakeWindowsFileSystem([
    "C:\\jdk\\bin\\java.exe",
    "C:\\jdk\\bin\\java.exe.COM"
  ]);
  assert.equal(
    resolveCommandPath("java.exe", {
      platform: "win32",
      pathEnv: "C:\\jdk\\bin",
      pathExt: ".COM;.EXE",
      fileSystem
    }),
    "C:\\jdk\\bin\\java.exe"
  );
});

test("quoted and relative win32 PATH entries", () => {
  const fileSystem = fakeWindowsFileSystem([
    "C:\\Program Files\\PHP\\php.exe",
    "C:\\repo\\php.exe"
  ]);
  const options = { platform: "win32", pathExt: ".EXE", fileSystem };
  assert.deepEqual(
    searchPathEntries(
      '"C:\\Program Files\\PHP";;.;bin;C:tools;\\\\server\\share',
      "win32"
    ),
    ["C:\\Program Files\\PHP", "\\\\server\\share"]
  );
  assert.equal(
    resolveCommandPath("php", {
      ...options,
      pathEnv: '.;"C:\\Program Files\\PHP"'
    }),
    "C:\\Program Files\\PHP\\php.EXE"
  );
  // The excluded input is compared without regard to case.
  assert.equal(
    resolveCommandPath("php", {
      ...options,
      pathEnv: "C:\\repo",
      excludeRoot: "c:\\REPO"
    }),
    null
  );
  assert.equal(
    resolveCommandPath("C:\\Repo\\php.exe", {
      ...options,
      excludeRoot: "c:\\repo"
    }),
    null
  );
  // An input at the root of a drive excludes the whole drive.
  assert.equal(
    resolveCommandPath("php", {
      ...options,
      pathEnv: '"C:\\Program Files\\PHP"',
      excludeRoot: "C:\\"
    }),
    null
  );
});

test("POSIX PATH entries that are empty or relative are dropped", () => {
  assert.deepEqual(searchPathEntries(":/usr/bin::bin:./x:/opt/bin", "linux"), [
    "/usr/bin",
    "/opt/bin"
  ]);
});

test("an input at the file system root excludes every PATH directory", () => {
  const dir = makeTempDir();
  try {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    makeExecutable(bin, "fakeprog");
    assert.equal(
      resolveCommandPath("fakeprog", { pathEnv: bin, excludeRoot: sep }),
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
    assert.equal(resolveCommandPath("fakeprog", { pathEnv: bin }), prog);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a missing command resolves to null", () => {
  const dir = makeTempDir();
  try {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    assert.equal(resolveCommandPath("no-such-command", { pathEnv: bin }), null);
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
