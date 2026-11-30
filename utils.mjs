import { join, basename, sep, resolve, isAbsolute } from "node:path";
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

const matchesExtension = (fileWithDir, extn, regex) =>
  regex.test(fileWithDir) ||
  (extn &&
    !extn.includes(".") &&
    fileWithDir.toLowerCase().endsWith(extn.toLowerCase()));

// The walk keeps the real paths of the directories on the current descent
// path in dirChain, so a link that points back to one of them ends the
// descent instead of looping. Entries are inspected with lstat, and a link
// is followed only when its real path stays under the real path of the
// input. Any entry that cannot be inspected is skipped rather than aborting
// the whole discovery.
const collectFiles = (
  dir,
  extn,
  files,
  result,
  regex,
  ignore_node_modules,
  rootRealPath,
  dirChain
) => {
  result = result || [];
  regex = regex || new RegExp(`\\${extn}$`);
  try {
    files = files || readdirSync(dir);
  } catch (error) {
    // A directory that cannot be read contributes no files.
    return result;
  }
  const currentRealPath = dirChain[dirChain.length - 1];
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    if (
      (ignore_node_modules && file.startsWith(".")) ||
      IGNORE_FILE_PATTERN.test(file)
    ) {
      continue;
    }
    const fileWithDir = join(dir, file);
    try {
      const stats = lstatSync(fileWithDir);
      let realPath = null;
      if (stats.isSymbolicLink()) {
        try {
          realPath = realpathSync(fileWithDir);
        } catch (error) {
          // A dangling link resolves nowhere and is skipped.
          continue;
        }
        if (
          realPath !== rootRealPath &&
          !realPath.startsWith(rootRealPath + sep)
        ) {
          // Links that leave the input are not followed.
          continue;
        }
      }
      let targetStats = stats;
      if (realPath) {
        // For a link, the kind of the resolved target decides.
        targetStats = statSync(realPath);
      }
      if (targetStats.isDirectory()) {
        // Ignore directories
        const dirName = basename(fileWithDir);
        if (
          (ignore_node_modules && dirName.startsWith(".")) ||
          IGNORE_DIRS.includes(dirName.toLowerCase()) ||
          (ignore_node_modules && dirName.toLowerCase() === "node_modules")
        ) {
          continue;
        }
        // A plain directory inherits the parent's real path, so no extra
        // lookup is needed. A linked directory was resolved above.
        const targetRealPath = realPath || join(currentRealPath, file);
        if (dirChain.includes(targetRealPath)) {
          continue;
        }
        dirChain.push(targetRealPath);
        result = collectFiles(
          fileWithDir,
          extn,
          null,
          result,
          regex,
          ignore_node_modules,
          rootRealPath,
          dirChain
        );
        dirChain.pop();
      } else if (
        targetStats.isFile() &&
        matchesExtension(fileWithDir, extn, regex)
      ) {
        result.push(fileWithDir);
      }
    } catch (error) {
      // One broken entry is skipped, not fatal.
    }
  }
  return result;
};

export const getAllFiles = (
  dir,
  extn,
  files,
  result,
  regex,
  ignore_node_modules = true
) => {
  let rootRealPath;
  try {
    rootRealPath = realpathSync(dir);
  } catch (error) {
    // An input that cannot be resolved contains no files.
    return result || [];
  }
  return collectFiles(
    dir,
    extn,
    files,
    result,
    regex,
    ignore_node_modules,
    rootRealPath,
    [rootRealPath]
  );
};

const DEFAULT_PATH_EXT = ".COM;.EXE;.BAT;.CMD";

// Paths are compared by their real location when possible, so that a link
// into an excluded tree cannot slip past the check.
const toComparablePath = (somePath) => {
  try {
    return realpathSync(somePath);
  } catch (error) {
    return resolve(somePath);
  }
};

const isInside = (child, root) => child === root || child.startsWith(root + sep);

export const resolveCommandPath = (command, options = {}) => {
  if (!command) {
    return null;
  }
  const platform = options.platform || process.platform;
  const isWindows = platform === "win32";
  const excludedRoots = []
    .concat(options.excludeRoot || [])
    .filter(Boolean)
    .map(toComparablePath);
  if (command.includes("/") || (isWindows && command.includes("\\"))) {
    // An explicit path is verified rather than trusted: it has to exist as a
    // regular file outside the excluded roots.
    const resolvedPath = resolve(command);
    let stats;
    try {
      stats = statSync(resolvedPath);
    } catch (error) {
      return null;
    }
    if (!stats.isFile()) {
      return null;
    }
    const realCommandPath = toComparablePath(resolvedPath);
    if (excludedRoots.some((root) => isInside(realCommandPath, root))) {
      return null;
    }
    return resolvedPath;
  }
  const searchPath =
    options.pathEnv !== undefined ? options.pathEnv : process.env.PATH;
  if (!searchPath) {
    return null;
  }
  const cwdRealPath = toComparablePath(process.cwd());
  const pathExt =
    options.pathExt !== undefined
      ? options.pathExt
      : process.env.PATHEXT || DEFAULT_PATH_EXT;
  const extensions = isWindows
    ? pathExt.split(";").map((extn) => extn.trim()).filter(Boolean)
    : [];
  for (const entry of searchPath.split(isWindows ? ";" : ":")) {
    if (!entry || !isAbsolute(entry)) {
      // An empty PATH entry means the working directory on POSIX, and a
      // relative entry is never trusted.
      continue;
    }
    const entryRealPath = toComparablePath(entry);
    if (
      excludedRoots.some((root) => isInside(entryRealPath, root)) ||
      isInside(entryRealPath, cwdRealPath)
    ) {
      continue;
    }
    // On Windows the PATHEXT extensions are tried in order, then the bare
    // name.
    const candidateNames = extensions.length
      ? [...extensions.map((extn) => `${command}${extn}`), command]
      : [command];
    for (const candidateName of candidateNames) {
      const candidatePath = join(entry, candidateName);
      let stats;
      try {
        stats = statSync(candidatePath);
      } catch (error) {
        continue;
      }
      if (!stats.isFile()) {
        continue;
      }
      if (!isWindows) {
        try {
          accessSync(candidatePath, constants.X_OK);
        } catch (error) {
          continue;
        }
      }
      const candidateRealPath = toComparablePath(candidatePath);
      if (
        excludedRoots.some((root) => isInside(candidateRealPath, root)) ||
        isInside(candidateRealPath, cwdRealPath)
      ) {
        continue;
      }
      return candidatePath;
    }
  }
  return null;
};

// The detect functions keep their *_CMD overrides, but every command goes
// through the lookup first and falls back to the given value only when the
// lookup finds nothing.
const commandToSpawn = (command) => resolveCommandPath(command) || command;

export const detectJava = () => {
  let result = spawnSync(
    commandToSpawn(process.env.JAVA_CMD || "java"),
    ["-version"],
    {
      encoding: "utf-8"
    }
  );
  if (result.status !== 0 || result.error) {
    return false;
  }
  return true;
};

export const detectPhp = () => {
  let result = spawnSync(
    commandToSpawn(process.env.PHP_CMD || "php"),
    ["--version"],
    {
      encoding: "utf-8"
    }
  );
  if (result.status !== 0 || result.error) {
    return false;
  }
  return true;
};

export const detectRuby = (versionNeeded) => {
  let result = spawnSync(
    commandToSpawn(process.env.RUBY_CMD || "ruby"),
    ["--version"],
    {
      encoding: "utf-8"
    }
  );
  if (result.status !== 0 || result.error) {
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

export const detectScala = () => {
  let result = spawnSync(
    commandToSpawn(process.env.SCALA_CMD || "scala"),
    ["--version"],
    {
      encoding: "utf-8"
    }
  );
  if (result.status !== 0 || result.error) {
    return false;
  }
  return true;
};

export const detectScalac = () => {
  let result = spawnSync(
    commandToSpawn(process.env.SCALAC_CMD || "scalac"),
    ["--version"],
    {
      encoding: "utf-8"
    }
  );
  if (result.status !== 0 || result.error) {
    return false;
  }
  return true;
};
