export interface QrCardDetails {
  merchant: string;
  amount: string;
  rows: Array<[label: string, value: string]>;
  footer: string;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("QR image could not be loaded"));
    img.src = src;
  });
}

/** Draws the QR with the payment details a customer needs when they open it later from the gallery. */
export async function composeQrCard(qrSrc: string, d: QrCardDetails): Promise<Blob> {
  const qr = await loadImage(qrSrc);
  const W = 720, PAD = 48, QR = 480, ROW = 44;
  const H = 200 + QR + 40 + d.rows.length * ROW + 120;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext("2d");
  if (!g) throw new Error("Canvas is not available");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, W, H);
  g.textAlign = "center";
  g.fillStyle = "#111827";
  g.font = "600 34px system-ui, sans-serif";
  g.fillText(d.merchant.slice(0, 40), W / 2, 70, W - PAD * 2);
  g.fillStyle = "#2563eb";
  g.font = "700 64px system-ui, sans-serif";
  g.fillText(`₹${d.amount}`, W / 2, 150);
  g.imageSmoothingEnabled = false; // keep QR modules sharp
  g.drawImage(qr, (W - QR) / 2, 190, QR, QR);
  g.strokeStyle = "#e5e7eb";
  g.strokeRect((W - QR) / 2 - 1, 189, QR + 2, QR + 2);
  let y = 190 + QR + 60;
  g.textAlign = "left";
  for (const [label, value] of d.rows) {
    g.fillStyle = "#6b7280";
    g.font = "400 24px system-ui, sans-serif";
    g.fillText(label, PAD, y);
    g.fillStyle = "#111827";
    g.font = "600 24px system-ui, sans-serif";
    g.textAlign = "right";
    g.fillText(value, W - PAD, y, W - PAD * 2 - 170);
    g.textAlign = "left";
    y += ROW;
  }
  g.fillStyle = "#6b7280";
  g.font = "400 22px system-ui, sans-serif";
  g.textAlign = "center";
  g.fillText(d.footer, W / 2, H - 40, W - PAD * 2);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not create image"))), "image/png"));
}

/** Phones: share sheet (offers Save to gallery). Elsewhere, and if sharing fails: a normal download. */
export async function saveImage(blob: Blob, filename: string): Promise<"shared" | "downloaded"> {
  const file = new File([blob], filename, { type: blob.type });
  const touch = window.matchMedia?.("(pointer: coarse)").matches;
  if (touch && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: filename });
      return "shared";
    } catch (e) {
      if ((e as Error).name === "AbortError") return "shared"; // user closed the sheet
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  return "downloaded";
}
