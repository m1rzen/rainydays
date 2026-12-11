const windows = new Set(("SystemRoot windir ComSpec PATH PATHEXT TEMP TMP USERPROFILE HOMEDRIVE HOMEPATH APPDATA LOCALAPPDATA " +
  "ProgramFiles ProgramFiles(x86) ProgramData CommonProgramFiles NUMBER_OF_PROCESSORS PROCESSOR_ARCHITECTURE OS").toUpperCase().split(" "));
const posix = new Set(["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "TERM"]);

export function projectEnv(sourceEnv, platform = process.platform) {
  const allowed = platform === "win32" ? windows : posix;
  return Object.fromEntries(Object.keys(sourceEnv).filter(key => allowed.has(key.toUpperCase())).map(key => [key, sourceEnv[key]]));
}
