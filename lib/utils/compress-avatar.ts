/**
 * Compresses ONLY the saved display avatar AFTER 128-D face descriptor extraction
 * has already completed on the clean canvas. Produces a crisp max 256x256 JPEG
 * at 0.72 quality (~12–22 KB instead of 250–500 KB) to cut database storage
 * and egress for all future student registrations.
 *
 * Returns the original data URL safely if Canvas APIs are unavailable (SSR/edge).
 */
export async function compressAvatarForStorage(
  sourceDataUrl: string,
  maxDimension = 256,
  quality = 0.72
): Promise<string> {
  if (
    typeof window === "undefined" ||
    typeof document === "undefined" ||
    !sourceDataUrl ||
    !sourceDataUrl.startsWith("data:image/")
  ) {
    return sourceDataUrl;
  }

  return new Promise<string>((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";

    const timer = window.setTimeout(() => resolve(sourceDataUrl), 5_000);

    img.onload = () => {
      window.clearTimeout(timer);
      try {
        const srcW = img.naturalWidth || img.width;
        const srcH = img.naturalHeight || img.height;
        if (!srcW || !srcH) {
          resolve(sourceDataUrl);
          return;
        }

        const scale = Math.min(1, maxDimension / Math.max(srcW, srcH));
        const targetW = Math.max(1, Math.round(srcW * scale));
        const targetH = Math.max(1, Math.round(srcH * scale));

        const canvas = document.createElement("canvas");
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(sourceDataUrl);
          return;
        }

        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, targetW, targetH);
        ctx.drawImage(img, 0, 0, targetW, targetH);

        const compressed = canvas.toDataURL("image/jpeg", quality);
        resolve(
          compressed.startsWith("data:image/jpeg") &&
            compressed.length < sourceDataUrl.length
            ? compressed
            : sourceDataUrl
        );
      } catch {
        resolve(sourceDataUrl);
      }
    };

    img.onerror = () => {
      window.clearTimeout(timer);
      resolve(sourceDataUrl);
    };

    img.src = sourceDataUrl;
  });
}
