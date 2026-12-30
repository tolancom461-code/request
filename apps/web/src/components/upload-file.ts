// Browsers often infer the type from the filename. Correct common mislabels
// without re-encoding the file. The server still validates and decodes it.
export async function imageUploadFile(file: File): Promise<File> {
  const header = await new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = reader.onabort = () => reject(reader.error);
    reader.readAsArrayBuffer(file.slice(0, 12));
  });
  const starts = (...bytes: number[]) => bytes.every((b, i) => header[i] === b);
  let ext: string;
  if (starts(0xff, 0xd8, 0xff)) ext = "jpeg";
  else if (starts(0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10)) ext = "png";
  else if (starts(82, 73, 70, 70) && String.fromCharCode(...header.slice(8)) === "WEBP") ext = "webp";
  else return file;
  const type = "image/" + ext;
  if (file.type === type) return file;
  return new File([file], file.name.replace(/\.[^.]*$/, "") + "." + ext, {
    type, lastModified: file.lastModified,
  });
}
