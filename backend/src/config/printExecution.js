const mode = process.env.PRINT_EXECUTION_MODE ??
  (process.env.NODE_ENV === "production" || (process.platform !== "win32" && process.env.NODE_ENV !== "test")
    ? "disabled" : "windows-local");
if (!["windows-local", "browser", "disabled"].includes(mode) ||
    (mode === "windows-local" && process.platform !== "win32" && process.env.NODE_ENV !== "test")) {
  throw new Error("Invalid PRINT_EXECUTION_MODE for this platform");
}
const helperFlag = process.env.WINDOWS_PRINT_HELPER_ENABLED;
if (helperFlag !== undefined && (!["true", "false"].includes(helperFlag) ||
    (helperFlag === "true" && mode !== "browser"))) {
  throw new Error("WINDOWS_PRINT_HELPER_ENABLED requires browser cloud mode");
}
module.exports = {
  printingEnabled: mode === "windows-local",
  browserPrintingEnabled: mode === "browser",
  windowsHelperEnabled: helperFlag === "true",
};
