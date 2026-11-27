// Décodage de QR codes à partir d'une image (capture d'écran, photo, flux webcam).
// Utilise jsQR (vendor/jsQR.js, chargé par une balise <script> → window.jsQR).

function scanCanvas(canvas) {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const result = window.jsQR(data, width, height, { inversionAttempts: "attemptBoth" });
  return result?.data || null;
}

// Essaie plusieurs tailles : jsQR est plus fiable quand le QR n'est ni minuscule ni énorme.
export function decodeQrFromSource(source, width, height) {
  const canvas = document.createElement("canvas");
  for (const maxSide of [1600, 1000, 2400, 700]) {
    const scale = Math.min(1, maxSide / Math.max(width, height));
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    canvas.getContext("2d", { willReadFrequently: true }).drawImage(source, 0, 0, canvas.width, canvas.height);
    const text = scanCanvas(canvas);
    if (text) return text;
    if (scale === 1) break; // l'image est déjà à taille réelle, inutile de recommencer
  }
  return null;
}

export async function decodeQrFromBlob(blob) {
  const bitmap = await createImageBitmap(blob);
  return decodeQrFromSource(bitmap, bitmap.width, bitmap.height);
}

export async function decodeQrFromDataUrl(dataUrl) {
  const blob = await (await fetch(dataUrl)).blob();
  return decodeQrFromBlob(blob);
}

export function decodeQrFromVideo(video) {
  if (!video.videoWidth) return null;
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext("2d", { willReadFrequently: true }).drawImage(video, 0, 0);
  return scanCanvas(canvas);
}
