import { join, basename, sep } from "node:path";
import {
  readdirSync,
  statSync,
  lstatSync,
  realpathSync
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

export const detectJava = () => {
  let result = spawnSync(process.env.JAVA_CMD || "java", ["-version"], {
    encoding: "utf-8"
  });
  if (result.status !== 0 || result.error) {
    return false;
  }
  return true;
};

export const detectPhp = () => {
  let result = spawnSync(process.env.PHP_CMD || "php", ["--version"], {
    encoding: "utf-8"
  });
  if (result.status !== 0 || result.error) {
    return false;
  }
  return true;
};

export const detectRuby = (versionNeeded) => {
  let result = spawnSync(process.env.RUBY_CMD || "ruby", ["--version"], {
    encoding: "utf-8"
  });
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
  let result = spawnSync(process.env.SCALA_CMD || "scala", ["--version"], {
    encoding: "utf-8"
  });
  if (result.status !== 0 || result.error) {
    return false;
  }
  return true;
};

export const detectScalac = () => {
  let result = spawnSync(process.env.SCALAC_CMD || "scalac", ["--version"], {
    encoding: "utf-8"
  });
  if (result.status !== 0 || result.error) {
    return false;
  }
  return true;
};
