import type { ManifestScanResult } from "./manifest-scanner";
import type { LocalAvroLoadLimits } from "./limits";

type DirectoryPickerWindow = Window & {
  showDirectoryPicker?: (options?: { mode?: "read" }) => Promise<FileSystemDirectoryHandle>;
};

export type LocalPickerResult =
  | { kind: "directory-handle"; handle: FileSystemDirectoryHandle; scan: ManifestScanResult }
  | { kind: "file-list"; scan: ManifestScanResult };

export function supportsLocalDirectoryPicker(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof (window as DirectoryPickerWindow).showDirectoryPicker === "function"
  );
}

export async function pickLocalDirectory(
  limits?: Partial<LocalAvroLoadLimits>,
): Promise<LocalPickerResult> {
  const scanOptions = limits === undefined ? {} : { limits };
  if (supportsLocalDirectoryPicker()) {
    const picker = (window as DirectoryPickerWindow).showDirectoryPicker;
    if (!picker) throw new Error("Directory picker is unavailable");
    // Invoke picker synchronously within the click gesture BEFORE dynamically importing scanner.
    const handle = await picker({ mode: "read" });
    const { scanLocalDirectoryHandle } = await import("./manifest-scanner");
    return {
      kind: "directory-handle",
      handle,
      scan: await scanLocalDirectoryHandle(handle, scanOptions),
    };
  }

  const files = await pickLocalFileList();
  const { scanLocalFileList } = await import("./manifest-scanner");
  return { kind: "file-list", scan: await scanLocalFileList(files, scanOptions) };
}

function pickLocalFileList(): Promise<File[]> {
  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.setAttribute("webkitdirectory", "");
    input.className = "sr-only";
    document.body.appendChild(input);
    const cleanup = () => input.remove();
    input.addEventListener("change", () => {
      const files = Array.from(input.files ?? []);
      cleanup();
      resolve(files);
    }, { once: true });
    input.addEventListener("cancel", () => {
      cleanup();
      reject(new DOMException("Directory selection cancelled", "AbortError"));
    }, { once: true });
    input.click();
  });
}