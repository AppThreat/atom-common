import path from "node:path";
import {
  readdirSync,
  statSync,
  lstatSync,
  realpathSync,
  accessSync,
  constants
} from "node:fs";
import { spawnSync } from "node:child_process";

const IGNORE_DIRS = process.env.ASTGEN_IGNORE_DIRS
  ? process.env.ASTGEN_IGNORE_DIRS.split(",")
  : [
      "venv",
      "docs",
      "e2e",
      "e2e-beta",
      "examples",
      "cypress",
      "jest-cache",
      "eslint-rules",
      "codemods",
      "flow-typed",
      "i18n"
    ];

const IGNORE_FILE_PATTERN = new RegExp(
  process.env.ASTGEN_IGNORE_FILE_PATTERN || "(three|\\.d)\\.(js|ts|jsx|tsx)$",
  "i"
);

const pathFor = (platform) => (platform === "win32" ? path.win32 : path.posix);

/**
 * Whether child is root itself or lies below it, compared segment by segment.
 * A root that already ends in a separator ("/" or "C:\") is not given a
 * second one, and on win32 the comparison ignores case, as the file system
 * does. Both paths are expected to be absolute and normalised, such as the
 * output of realpathSync.native.
 *
 * @param {string} child Path to test
 * @param {string} root Directory that should contain it
 * @param {string} [platform] Platform whose path rules apply
 * @returns {boolean}
 */
export const isPathInside = (child, root, platform = process.platform) => {
  if (!child || !root) {
    return false;
  }
  const isWindows = platform === "win32";
  const separators = isWindows ? ["\\", "/"] : ["/"];
  let childKey = child;
  let rootKey = root;
  if (isWindows) {
    childKey = childKey.replaceAll("/", "\\").toLowerCase();
    rootKey = rootKey.replaceAll("/", "\\").toLowerCase();
  }
  if (childKey === rootKey) {
    return true;
  }
  const sepChar = isWindows ? "\\" : "/";
  const prefix = separators.some((s) => rootKey.endsWith(s))
    ? rootKey
    : rootKey + sepChar;
  return childKey.startsWith(prefix);
};

const realPathOf = (somePath) => realpathSync.native(somePath);

const matchesExtension = (fileWithDir, extn, regex) =>
  regex.test(fileWithDir) ||
  (extn &&
    !extn.includes(".") &&
    fileWithDir.toLowerCase().endsWith(extn.toLowerCase()));

// The directory rules of the walk: dot directories and node_modules (when
// ignore_node_modules is set), the ASTGEN_IGNORE_DIRS names and any name that
// matches ASTGEN_IGNORE_FILE_PATTERN.
const isIgnoredDirName = (name, ignoreNodeModules) => {
  const lower = name.toLowerCase();
  return (
    (ignoreNodeModules && name.startsWith(".")) ||
    IGNORE_FILE_PATTERN.test(name) ||
    IGNORE_DIRS.includes(lower) ||
    (ignoreNodeModules && lower === "node_modules")
  );
};

// Entries are visited in the byte order of their UTF-8 names, the order Go's
// os.ReadDir returns, so this walk and parsa's discovery reach the same
// spelling of a directory first.
const byteOrder = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));

const LOGGED_READ_ERRORS = new Set(["EMFILE", "ENFILE", "EACCES", "EPERM"]);

const noteSkippedEntry = (state, entryPath, error) => {
  if (state.warned || !error || !LOGGED_READ_ERRORS.has(error.code)) {
    return;
  }
  state.warned = true;
  console.warn(
    `Some entries under ${state.root} could not be read and were skipped, starting with ${entryPath} (${error.code}).`
  );
};

// Walks the entries of one directory. Plain subdirectories are walked at
// once; directories reached through a link are queued in state.linked and
// walked after the plain tree. Every directory is walked at most once, keyed
// by its real path, which ends link cycles and stops repeated links to the
// same directory from multiplying the work.
const collectFiles = (
  dir,
  dirRealPath,
  entries,
  extn,
  regex,
  ignoreNodeModules,
  state,
  result
) => {
  const isWindows = process.platform === "win32";
  for (const file of entries) {
    if (
      (ignoreNodeModules && file.startsWith(".")) ||
      IGNORE_FILE_PATTERN.test(file)
    ) {
      continue;
    }
    const fileWithDir = path.join(dir, file);
    let stats;
    try {
      stats = lstatSync(fileWithDir);
    } catch (error) {
      noteSkippedEntry(state, fileWithDir, error);
      continue;
    }
    let realPath = null;
    if (stats.isSymbolicLink()) {
      try {
        realPath = realPathOf(fileWithDir);
        // For a link, the kind of the resolved target decides.
        stats = statSync(realPath);
      } catch (error) {
        // A dangling link resolves nowhere and is skipped.
        noteSkippedEntry(state, fileWithDir, error);
        continue;
      }
      if (!isPathInside(realPath, state.rootRealPath)) {
        // Links that leave the input are not followed.
        continue;
      }
      // The ignore rules apply to where the link leads as well as to its
      // name, so a link cannot bring an ignored directory back in.
      const segments = path
        .relative(state.rootRealPath, realPath)
        .split(path.sep)
        .filter(Boolean);
      const dirSegments = stats.isDirectory()
        ? segments
        : segments.slice(0, -1);
      if (dirSegments.some((s) => isIgnoredDirName(s, ignoreNodeModules))) {
        continue;
      }
    }
    if (stats.isDirectory()) {
      if (isIgnoredDirName(file, ignoreNodeModules)) {
        continue;
      }
      if (realPath) {
        state.linked.push({ dir: fileWithDir, realPath });
        continue;
      }
      // A plain directory inherits the real path of its parent, so no extra
      // lookup is needed.
      const childRealPath = path.join(dirRealPath, file);
      const key = isWindows ? childRealPath.toLowerCase() : childRealPath;
      if (state.visited.has(key)) {
        continue;
      }
      state.visited.add(key);
      let childEntries;
      try {
        childEntries = readdirSync(fileWithDir).sort(byteOrder);
      } catch (error) {
        noteSkippedEntry(state, fileWithDir, error);
        continue;
      }
      collectFiles(
        fileWithDir,
        childRealPath,
        childEntries,
        extn,
        regex,
        ignoreNodeModules,
        state,
        result
      );
    } else if (stats.isFile() && matchesExtension(fileWithDir, extn, regex)) {
      result.push(fileWithDir);
    }
  }
  return result;
};

/**
 * Lists the files under dir whose names match extn (or regex).
 *
 * Links are followed only when their real path stays under the real path of
 * dir, and a dangling link is skipped. Each directory is walked once, keyed by
 * its real path: the plain tree comes first, in byte order of the names, and
 * directories reached only through links come after it, in the order the
 * links were found. A directory that is reachable without a link is therefore
 * always listed under its plain path, and one reachable only through links is
 * listed under the first such link. Linked files are listed under every name
 * that leads to them.
 *
 * An input that cannot be resolved or read throws. An entry below it that
 * cannot be read is skipped, with one warning per call for permission and
 * open-file-limit errors.
 *
 * @param {string} dir Input directory
 * @param {string} extn Extension to match, such as ".js"
 * @param {string[]} [files] Names of the entries of dir, read when omitted
 * @param {string[]} [result] Array the matches are appended to
 * @param {RegExp} [regex] Pattern matched against each file path
 * @param {boolean} [ignore_node_modules] Skip node_modules and dot entries
 * @returns {string[]}
 */
export const getAllFiles = (
  dir,
  extn,
  files,
  result,
  regex,
  ignore_node_modules = true
) => {
  result = result || [];
  regex = regex || new RegExp(`\\${extn}$`);
  const rootRealPath = realPathOf(dir);
  const entries = (files || readdirSync(dir)).slice().sort(byteOrder);
  const isWindows = process.platform === "win32";
  const keyOf = (p) => (isWindows ? p.toLowerCase() : p);
  const state = {
    root: dir,
    rootRealPath,
    visited: new Set([keyOf(rootRealPath)]),
    linked: [],
    warned: false
  };
  collectFiles(
    dir,
    rootRealPath,
    entries,
    extn,
    regex,
    ignore_node_modules,
    state,
    result
  );
  // The queue grows while it is drained: a linked directory can hold links of
  // its own.
  for (let i = 0; i < state.linked.length; i++) {
    const { dir: linkedDir, realPath } = state.linked[i];
    const key = keyOf(realPath);
    if (state.visited.has(key)) {
      continue;
    }
    state.visited.add(key);
    let linkedEntries;
    try {
      linkedEntries = readdirSync(linkedDir).sort(byteOrder);
    } catch (error) {
      noteSkippedEntry(state, linkedDir, error);
      continue;
    }
    collectFiles(
      linkedDir,
      realPath,
      linkedEntries,
      extn,
      regex,
      ignore_node_modules,
      state,
      result
    );
  }
  return result;
};

const DEFAULT_PATH_EXT = ".COM;.EXE;.BAT;.CMD";

const defaultFileSystem = {
  statSync,
  accessSync,
  realpathSync: realpathSync.native
};

/**
 * The absolute directories of a PATH value, in order. Empty and relative
 * entries are dropped: an empty entry means the working directory on POSIX,
 * and a relative one is resolved against it. On win32 the entries are split
 * on ";" and surrounding double quotes are removed first.
 *
 * @param {string} pathEnv PATH value
 * @param {string} [platform] Platform whose path rules apply
 * @returns {string[]}
 */
export const searchPathEntries = (pathEnv, platform = process.platform) => {
  if (!pathEnv) {
    return [];
  }
  const isWindows = platform === "win32";
  const pathModule = pathFor(platform);
  return pathEnv
    .split(isWindows ? ";" : ":")
    .map((entry) => {
      if (isWindows) {
        entry = entry.trim();
        if (entry.length >= 2 && entry.startsWith('"') && entry.endsWith('"')) {
          entry = entry.slice(1, -1);
        }
      }
      return entry;
    })
    .filter((entry) => entry && pathModule.isAbsolute(entry));
};

/**
 * Resolves a command to the absolute path of a regular file, or null.
 *
 * A name without a separator is looked up in the absolute PATH directories
 * only, so the working directory is never searched; directories that lie
 * under an excluded root (the input being scanned) are skipped, as is a
 * candidate whose real path lies there. On win32 a name that carries an
 * extension is tried as given first, then with each PATHEXT extension, then
 * bare. A command given as a path is checked rather than trusted: it has to be
 * a regular file outside the excluded roots.
 *
 * @param {string} command Command name or path
 * @param {Object} [options]
 * @param {string|string[]} [options.excludeRoot] Directories whose programs are never used
 * @param {string} [options.pathEnv] PATH value, process.env.PATH by default
 * @param {string} [options.pathExt] PATHEXT value, used on win32
 * @param {string} [options.platform] Platform whose path rules apply
 * @param {Object} [options.fileSystem] statSync, accessSync and realpathSync to use
 * @returns {string|null}
 */
export const resolveCommandPath = (command, options = {}) => {
  if (!command) {
    return null;
  }
  const platform = options.platform || process.platform;
  const isWindows = platform === "win32";
  const pathModule = pathFor(platform);
  const fileSystem = { ...defaultFileSystem, ...(options.fileSystem || {}) };
  const comparable = (somePath) => {
    try {
      return fileSystem.realpathSync(somePath);
    } catch (error) {
      return pathModule.resolve(somePath);
    }
  };
  const excludedRoots = []
    .concat(options.excludeRoot || [])
    .filter(Boolean)
    .map(comparable);
  const isExcluded = (somePath) =>
    excludedRoots.some((root) => isPathInside(somePath, root, platform));
  const isRegularFile = (candidate) => {
    try {
      return fileSystem.statSync(candidate).isFile();
    } catch (error) {
      return false;
    }
  };
  if (command.includes("/") || (isWindows && command.includes("\\"))) {
    const resolvedPath = pathModule.resolve(command);
    if (!isRegularFile(resolvedPath) || isExcluded(comparable(resolvedPath))) {
      return null;
    }
    return resolvedPath;
  }
  const searchPath =
    options.pathEnv !== undefined ? options.pathEnv : process.env.PATH;
  const pathExt =
    options.pathExt !== undefined
      ? options.pathExt
      : process.env.PATHEXT || DEFAULT_PATH_EXT;
  let candidateNames = [command];
  if (isWindows) {
    const extensions = pathExt
      .split(";")
      .map((extn) => extn.trim())
      .filter(Boolean)
      .map((extn) => `${command}${extn}`);
    candidateNames = pathModule.extname(command)
      ? [command, ...extensions]
      : [...extensions, command];
  }
  for (const entry of searchPathEntries(searchPath, platform)) {
    if (isExcluded(comparable(entry))) {
      continue;
    }
    for (const candidateName of candidateNames) {
      const candidatePath = pathModule.join(entry, candidateName);
      if (!isRegularFile(candidatePath)) {
        continue;
      }
      if (!isWindows) {
        try {
          fileSystem.accessSync(candidatePath, constants.X_OK);
        } catch (error) {
          continue;
        }
      }
      if (isExcluded(comparable(candidatePath))) {
        continue;
      }
      return candidatePath;
    }
  }
  return null;
};

// Runs command with one version flag after resolving it. A command that does
// not resolve is not spawned, so the check fails instead of handing a bare
// name to the operating system.
const runVersionCheck = (command, args, options = {}) => {
  const resolved = resolveCommandPath(command, options);
  if (!resolved) {
    return null;
  }
  const result = spawnSync(resolved, args, {
    encoding: "utf-8"
  });
  if (result.status !== 0 || result.error) {
    return null;
  }
  return result;
};

export const detectJava = (options = {}) =>
  runVersionCheck(process.env.JAVA_CMD || "java", ["-version"], options) !==
  null;

export const detectPhp = (options = {}) =>
  runVersionCheck(process.env.PHP_CMD || "php", ["--version"], options) !==
  null;

export const detectRuby = (versionNeeded, options = {}) => {
  const result = runVersionCheck(
    process.env.RUBY_CMD || "ruby",
    ["--version"],
    options
  );
  if (!result) {
    return false;
  }
  const stdout = result.stdout;
  if (versionNeeded && stdout) {
    versionNeeded = versionNeeded.replaceAll(".x", ".");
    const cmdOutput = Buffer.from(stdout).toString();
    const versionStr = cmdOutput.trim().replaceAll("\r", "");
    return versionStr.startsWith(`ruby ${versionNeeded}`);
  }
  return true;
};

export const detectScala = (options = {}) =>
  runVersionCheck(process.env.SCALA_CMD || "scala", ["--version"], options) !==
  null;

export const detectScalac = (options = {}) =>
  runVersionCheck(
    process.env.SCALAC_CMD || "scalac",
    ["--version"],
    options
  ) !== null;
