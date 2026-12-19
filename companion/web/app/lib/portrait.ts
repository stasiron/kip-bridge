/**
 * Portrait for the console. Matches the Android client (CameraCaptureFragment.encodeAvatarJpeg):
 * a 512x512 baseline JPEG at quality 0.85. The game was only ever fed that shape.
 */
const EDGE = 512;
const MAX_BYTES = 380_000;
const JPEG_QUALITY_STEPS = [0.85, 0.75, 0.6, 0.45];
/** Android's res/raw/avatar_stub.jpeg (512x512), sent when the player takes no selfie. */
export const STUB_PORTRAIT_URL = "/avatar_stub.jpeg";

type Source = { image: CanvasImageSource; width: number; height: number; release: () => void };

function loadWithElement(file: Blob): Promise<Source> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.decoding = "async";
    image.onload = () => {
      resolve({
        image,
        width: image.naturalWidth,
        height: image.naturalHeight,
        release: () => {
          URL.revokeObjectURL(url);
          image.src = "";
        },
      });
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read the photo"));
    };
    image.src = url;
  });
}

/**
 * Phone cameras make 12–48 MP photos. Decoding one at full size can use hundreds of MB and
 * makes Safari reload the page ("the page crashed when adding a selfie"). createImageBitmap with
 * a resize decodes straight to a small bitmap where the browser supports it.
 */
async function loadSource(file: Blob): Promise<Source> {
  if (typeof createImageBitmap === "function") {
    try {
      const probe = await createImageBitmap(file, { resizeWidth: 1024, resizeQuality: "high", imageOrientation: "from-image" } as ImageBitmapOptions);
      return { image: probe, width: probe.width, height: probe.height, release: () => probe.close() };
    } catch {
      // Older Safari: fall through to <img>.
    }
  }
  return loadWithElement(file);
}

function canvasToJpegBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) reject(new Error("JPEG encode failed"));
        else resolve(blob);
      },
      "image/jpeg",
      quality,
    );
  });
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Center-crop to a square and encode 512x512 JPEG. */
export async function fileToJpegBase64(file: Blob): Promise<{ base64: string; bytes: number }> {
  const source = await loadSource(file);
  const canvas = document.createElement("canvas");
  try {
    const side = Math.min(source.width, source.height);
    if (!side) throw new Error("The photo is empty");
    const sx = (source.width - side) / 2;
    const sy = (source.height - side) / 2;
    canvas.width = EDGE;
    canvas.height = EDGE;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable");
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, EDGE, EDGE);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(source.image, sx, sy, side, side, 0, 0, EDGE, EDGE);
    for (const quality of JPEG_QUALITY_STEPS) {
      const blob = await canvasToJpegBlob(canvas, quality);
      if (blob.size <= MAX_BYTES || quality === JPEG_QUALITY_STEPS[JPEG_QUALITY_STEPS.length - 1]) {
        return { base64: await blobToBase64(blob), bytes: blob.size };
      }
    }
    throw new Error("Portrait encode failed");
  } finally {
    source.release();
    // Free the canvas backing store at once (iOS keeps it otherwise).
    canvas.width = 0;
    canvas.height = 0;
  }
}

/** The stock portrait the Android app sends when there is no photo. */
export async function stubPortraitBase64(): Promise<string> {
  const response = await fetch(STUB_PORTRAIT_URL, { cache: "force-cache" });
  if (!response.ok) throw new Error(`Default portrait missing (${response.status})`);
  return blobToBase64(await response.blob());
}
