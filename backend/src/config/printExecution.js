const mode = process.env.PRINT_EXECUTION_MODE ??
  (process.env.NODE_ENV === "production" || (process.platform !== "win32" && process.env.NODE_ENV !== "test")
    ? "disabled" : "windows-local");
if (!["windows-local", "disabled"].includes(mode) ||
    (mode === "windows-local" && process.platform !== "win32" && process.env.NODE_ENV !== "test")) {
  throw new Error("Invalid PRINT_EXECUTION_MODE for this platform");
}
module.exports = { printingEnabled: mode === "windows-local" };
