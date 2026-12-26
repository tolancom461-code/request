import sharp from "sharp";

// Bound the raw bitmap and release each page before rendering the next one.
export async function renderInvoicePdf(bytes: Buffer, count: number, signal: AbortSignal) {
  const { PDFiumLibrary } = await import("@hyzyla/pdfium");
  const library = await PDFiumLibrary.init();
  try {
    const doc = await library.loadDocument(bytes);
    try {
      if (count !== doc.getPageCount() || count < 1 || count > 30) throw Error("invalid");
      const images: string[] = [];
      let size = 0;
      for (let i = 0; i < count; i++) {
        signal.throwIfAborted();
        const page = doc.getPage(i);
        try {
          const { originalWidth: w, originalHeight: h } = page.getOriginalSize();
          if (!(w > 0 && h > 0 && Number.isFinite(w + h))) throw Error("invalid");
          const scale = Math.min(4, 2600 / Math.max(w, h));
          if (Math.min(w, h) * scale < 1) throw Error("invalid");
          const frame = await page.render({ scale, colorSpace: "RGBA", transparent: false });
          const jpeg = await sharp(frame.data, { raw: { width: frame.width, height: frame.height, channels: 4 } })
            .flatten({ background: "white" })
            .jpeg({ quality: 92, chromaSubsampling: "4:4:4" })
            .toBuffer();
          size += jpeg.length;
          if (size > 32 * 1024 * 1024) throw Error("invalid");
          images.push("data:image/jpeg;base64," + jpeg.toString("base64"));
        } finally {
          page.close();
        }
      }
      return images;
    } finally {
      doc.destroy();
    }
  } finally {
    library.destroy();
  }
}
